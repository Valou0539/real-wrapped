import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  SpotifyArtistGenres,
  SpotifyCover,
  SpotifyTrackResolution,
} from "../../../shared/types/spotify";

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const SEARCH_URL = "https://api.spotify.com/v1/search";
const TRACKS_URL = "https://api.spotify.com/v1/tracks";
const ALBUMS_URL = "https://api.spotify.com/v1/albums";
const REQUEST_TIMEOUT = 4000;
const MAX_RETRIES = 2;
const MAX_INLINE_WAIT = 2000;
const PATIENT_MAX_RETRIES = 6;
const PATIENT_MAX_WAIT = 30_000;
const QUOTA_COOLDOWN = 60_000;
const ALBUM_URL_PATTERN =
  /^https:\/\/open\.spotify\.com\/album\/[A-Za-z0-9]{22}$/;
const ARTIST_URL_PATTERN =
  /^https:\/\/open\.spotify\.com\/artist\/[A-Za-z0-9]{22}$/;
const TRACK_ID_PATTERN = /^[A-Za-z0-9]{22}$/;
const MARKET_PATTERN = /^[A-Z]{2}$/;
// Bump when cached keys or values change incompatibly.
const SPOTIFY_CATALOG_CACHE_VERSION = 3;

export interface SpotifyCatalogOptions {
  clientId: string;
  clientSecret: string;
  market: string;
  cacheFilePath?: string;
}

export class SpotifyCatalogError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

class RejectedTokenError extends SpotifyCatalogError {
  constructor() {
    super(502, "Spotify catalog authentication failed");
  }
}

interface SpotifyTokenResponse {
  access_token?: string;
  expires_in?: number;
}

interface SpotifyAlbum {
  id?: string;
  name?: string;
  album_type?: string;
  images?: { url?: string }[];
  external_urls?: { spotify?: string };
}

interface SpotifyTrack {
  id?: string;
  name?: string;
  artists?: { name?: string }[];
  album?: SpotifyAlbum;
}

interface SpotifyArtist {
  name?: string;
  external_urls?: { spotify?: string };
  genres?: string[];
}

interface SpotifySearchResponse {
  tracks?: { items?: (SpotifyTrack | null)[] };
  artists?: { items?: (SpotifyArtist | null)[] };
}

interface UpstreamError {
  statusCode?: number;
  response?: { status?: number; headers?: Headers };
  data?: { error?: { reason?: string } };
  _data?: { error?: { reason?: string } };
}

interface CachedTrack {
  id?: string;
  artists: string[];
  cover: SpotifyCover | null;
  albumName?: string;
  spotifyAlbumId?: string;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const normalize = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const trackSearchCacheKey = (artistName: string, trackName: string) =>
  `track:${JSON.stringify([normalize(artistName), normalize(trackName)])}`;
const searchTerm = (name: string) => name.replace(/["\\]/g, " ").trim();

// Punctuation differs between the export titles and Spotify's canonical ones
// ("(from the series…)" vs "- from the series…"): compare alphanumerics only.
const trackKey = (name: string) =>
  normalize(name).replace(/[^\p{L}\p{N}]+/gu, "");

// Loose fallback for export titles tagged "(feat. X)" whose canonical Spotify
// title drops the tag entirely: strip bracketed segments from the EXPORT side
// and compare against the candidate's full key. Deliberately asymmetric so a
// plain export title never matches a "(Live)"/"(Acoustic)" variant.
const strippedExportKey = (name: string) =>
  trackKey(name.replace(/\s*[\(\[][^\)\]]*[\)\]]/g, " "));

const parseRetryAfter = (value: string | null | undefined): number => {
  if (!value) return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : new Date(value).getTime() - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const publicImageUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const trustedHost =
      url.hostname === "i.scdn.co" || url.hostname.endsWith(".spotifycdn.com");
    return url.protocol === "https:" &&
      trustedHost &&
      !url.username &&
      !url.password
      ? value
      : undefined;
  } catch {
    return undefined;
  }
};

export const createSpotifyCatalog = ({
  clientId,
  clientSecret,
  market,
  cacheFilePath,
}: SpotifyCatalogOptions) => {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  const countryCode = market.trim().toUpperCase();
  const configured = !!id && !!secret && MARKET_PATTERN.test(countryCode);

  let token: { value: string; expiresAt: number } | undefined;
  let pendingToken: Promise<string> | undefined;
  let cooldownUntil = 0;

  const HIT_TTL = 24 * 60 * 60 * 1000;
  const MISS_TTL = 10 * 60 * 1000;
  const CACHE_LIMIT = 30_000;
  const CACHE_WRITE_DELAY = 2000;
  const cache = new Map<string, CacheEntry>();
  const pendingResults = new Map<string, Promise<unknown>>();
  const persistentCachePath = cacheFilePath?.trim() || undefined;
  let persistentCacheLoad: Promise<void> | undefined;
  let cacheWrite: Promise<void> | undefined;
  let cacheDirty = false;
  let cacheWriteTimer: ReturnType<typeof setTimeout> | undefined;
  let cacheWriteWarningShown = false;

  const MAX_CONCURRENT_SEARCHES = 4;
  let inFlightSearches = 0;
  const searchQueue: Array<() => void> = [];

  const acquireSearchSlot = async (): Promise<() => void> => {
    while (inFlightSearches >= MAX_CONCURRENT_SEARCHES) {
      await new Promise<void>((resolve) => {
        searchQueue.push(resolve);
      });
    }
    inFlightSearches++;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      inFlightSearches--;
      searchQueue.shift()?.();
    };
  };

  const cacheStorageKey = (key: string): string =>
    createHash("sha256").update(`${countryCode}\n${key}`).digest("hex");

  const isCacheEntry = (entry: unknown): entry is CacheEntry =>
    !!entry &&
    typeof entry === "object" &&
    "value" in entry &&
    typeof (entry as CacheEntry).expiresAt === "number" &&
    Number.isFinite((entry as CacheEntry).expiresAt);

  const trimCache = (): boolean => {
    let trimmed = false;
    while (cache.size > CACHE_LIMIT) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
      trimmed = true;
    }
    return trimmed;
  };

  const flushCache = async (): Promise<void> => {
    if (!persistentCachePath) return;
    if (cacheWriteTimer) {
      clearTimeout(cacheWriteTimer);
      cacheWriteTimer = undefined;
    }
    while (cacheWrite) await cacheWrite;
    if (!cacheDirty) return;
    cacheDirty = false;

    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(key);
    }
    const path = persistentCachePath;
    const temporaryPath = `${path}.${process.pid}.tmp`;
    cacheWrite = (async () => {
      try {
        await mkdir(dirname(path), { recursive: true });
        const payload = JSON.stringify({
          version: SPOTIFY_CATALOG_CACHE_VERSION,
          entries: Object.fromEntries(cache),
        });
        await writeFile(temporaryPath, payload, {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(temporaryPath, path);
      } catch {
        await unlink(temporaryPath).catch(() => {});
        if (!cacheWriteWarningShown) {
          console.warn("Spotify catalog cache could not be persisted");
          cacheWriteWarningShown = true;
        }
      } finally {
        cacheWrite = undefined;
      }
    })();
    await cacheWrite;
  };

  const schedulePersistentCacheWrite = (): void => {
    if (!persistentCachePath) return;
    cacheDirty = true;
    if (cacheWriteTimer) return;
    const timer = setTimeout(() => {
      cacheWriteTimer = undefined;
      void flushCache();
    }, CACHE_WRITE_DELAY);
    if (
      typeof timer === "object" &&
      "unref" in timer &&
      typeof timer.unref === "function"
    ) {
      timer.unref();
    }
    cacheWriteTimer = timer;
  };

  const loadPersistentCache = async (): Promise<void> => {
    if (!persistentCachePath) return;
    try {
      const parsed = JSON.parse(
        await readFile(persistentCachePath, "utf8"),
      ) as { version?: unknown; entries?: unknown } | null;
      if (parsed?.version !== SPOTIFY_CATALOG_CACHE_VERSION) {
        cacheDirty = true;
        await flushCache();
        return;
      }
      if (!parsed.entries || typeof parsed.entries !== "object") return;

      const now = Date.now();
      let expiredEntries = false;
      for (const [key, entry] of Object.entries(parsed.entries)) {
        if (isCacheEntry(entry) && entry.expiresAt > now) {
          cache.set(key, { value: entry.value, expiresAt: entry.expiresAt });
        } else {
          expiredEntries = true;
        }
      }
      const trimmed = trimCache();
      if (expiredEntries || trimmed) schedulePersistentCacheWrite();
    } catch {
      /* missing or unreadable snapshot is a cache miss */
    }
  };

  const readCache = (key: string): CacheEntry | undefined => {
    const hit = cache.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      cache.delete(key);
      schedulePersistentCacheWrite();
      return undefined;
    }
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  };

  const seedTrackIdCache = (entry: CacheEntry): boolean => {
    const track = entry.value as Partial<CachedTrack> | null;
    if (
      !track ||
      typeof track.id !== "string" ||
      !TRACK_ID_PATTERN.test(track.id) ||
      !Array.isArray(track.artists) ||
      !track.artists.every((artist) => typeof artist === "string") ||
      !("cover" in track) ||
      entry.expiresAt <= Date.now()
    ) {
      return false;
    }
    const key = cacheStorageKey(`track-id:${track.id}`);
    const existing = cache.get(key);
    if (existing?.value && existing.expiresAt > Date.now()) return false;
    // Aliases share the source expiry: reading an old search must not give
    // its metadata another 24 hours of validity.
    cache.delete(key);
    cache.set(key, { value: track, expiresAt: entry.expiresAt });
    return true;
  };

  const storeCache = (key: string, value: unknown): void => {
    cache.delete(key);
    const entry = {
      value,
      expiresAt: Date.now() + (value ? HIT_TTL : MISS_TTL),
    };
    cache.set(key, entry);
    seedTrackIdCache(entry);
    trimCache();
    schedulePersistentCacheWrite();
  };

  const cached = async <T>(
    key: string,
    fetcher: () => Promise<T | null>,
  ): Promise<T | null> => {
    if (!configured) {
      throw new SpotifyCatalogError(503, "Spotify catalog is not configured");
    }
    if (persistentCachePath) {
      await (persistentCacheLoad ??= loadPersistentCache());
    }
    const storageKey = cacheStorageKey(key);
    const hit = readCache(storageKey);
    if (hit) {
      if (seedTrackIdCache(hit)) {
        trimCache();
        schedulePersistentCacheWrite();
      }
      return hit.value as T | null;
    }

    const pending = pendingResults.get(storageKey);
    if (pending) return pending as Promise<T | null>;

    const result = fetcher()
      .then((value) => {
        storeCache(storageKey, value);
        return value;
      })
      .finally(() => {
        pendingResults.delete(storageKey);
      });

    pendingResults.set(storageKey, result);
    return result;
  };

  const tooManyRequests = (waitMs: number) =>
    new SpotifyCatalogError(
      429,
      "Spotify catalog is rate limited",
      Math.max(1, Math.ceil(waitMs / 1000)),
    );

  // Patient mode is for bulk import jobs: instead of failing fast like the
  // user-facing cover lookups, it waits out rate-limit cooldowns and retries
  // transient server/network errors, at the cost of much slower responses.
  const send = async <T>(
    request: () => Promise<T>,
    isSearch: boolean,
    patient = false,
    badRequestIsNotFound = false,
  ): Promise<T> => {
    const maxAttempts = patient ? PATIENT_MAX_RETRIES : MAX_RETRIES;
    const maxWait = patient ? PATIENT_MAX_WAIT : MAX_INLINE_WAIT;
    for (let attempt = 0; ; attempt++) {
      const preWait = cooldownUntil - Date.now();
      if (preWait > 0) {
        if (preWait > maxWait || attempt >= maxAttempts) {
          throw tooManyRequests(preWait);
        }
        await sleep(preWait);
      }

      try {
        return await request();
      } catch (rawError) {
        const error = rawError as UpstreamError;
        const status = error.response?.status ?? error.statusCode;

        if (status === 429) {
          const retryAfterMs = parseRetryAfter(
            error.response?.headers?.get("retry-after"),
          );
          const reason = (error.data ?? error._data)?.error?.reason;
          const quotaExceeded = reason === "QUOTA_EXCEEDED";
          const now = Date.now();
          const wait = Math.max(
            500 * 2 ** attempt,
            retryAfterMs,
            quotaExceeded ? QUOTA_COOLDOWN : 0,
          );
          cooldownUntil = Math.max(cooldownUntil, now + wait);
          const remaining = cooldownUntil - now;
          if (quotaExceeded || attempt >= maxAttempts || remaining > maxWait) {
            throw tooManyRequests(remaining);
          }
          await sleep(remaining);
          continue;
        }
        if (!status || status >= 500) {
          // Spotify regularly answers searches with transient 503/504 under
          // concurrency: retry them in patient mode instead of dropping the
          // artist/track from the enrichment.
          if (patient && attempt < maxAttempts) {
            await sleep(Math.min(500 * 2 ** attempt, 4000));
            continue;
          }
          throw new SpotifyCatalogError(
            503,
            "Spotify catalog temporarily unavailable",
          );
        }
        if (status === 401 && isSearch) throw new RejectedTokenError();
        if (status === 401 || (status === 400 && !isSearch)) {
          throw new SpotifyCatalogError(
            502,
            "Spotify catalog authentication failed",
          );
        }
        if (status === 403) {
          throw new SpotifyCatalogError(502, "Spotify catalog access denied");
        }
        // Spotify answers unknown or malformed track ids with a 400 (not a
        // 404): for direct id lookups that means "gone from the catalog",
        // which callers treat as a miss and fall back to searching.
        if (
          (status === 404 || (status === 400 && badRequestIsNotFound)) &&
          isSearch
        )
          throw new SpotifyCatalogError(404, "Not found");
        throw new SpotifyCatalogError(502, "Spotify catalog request failed");
      }
    }
  };

  const requestToken = async (): Promise<string> => {
    const response = await send(
      () =>
        $fetch<SpotifyTokenResponse>(TOKEN_URL, {
          method: "POST",
          retry: 0,
          timeout: REQUEST_TIMEOUT,
          headers: {
            Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
          }).toString(),
        }),
      false,
    );
    const accessToken = response?.access_token;
    const expiresIn = response?.expires_in;
    if (
      typeof accessToken !== "string" ||
      !accessToken.trim() ||
      typeof expiresIn !== "number" ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new SpotifyCatalogError(
        502,
        "Spotify catalog authentication failed",
      );
    }
    token = {
      value: accessToken,
      expiresAt:
        Date.now() + expiresIn * 1000 - Math.min(30_000, expiresIn * 100),
    };
    return accessToken;
  };

  const getToken = (): Promise<string> => {
    if (token && token.expiresAt > Date.now()) {
      return Promise.resolve(token.value);
    }
    pendingToken ??= requestToken().finally(() => {
      pendingToken = undefined;
    });
    return pendingToken;
  };

  // The same recording is often released both as a single/EP and on an
  // album, and Spotify returns one item per release. album_type ranks them
  // ("album" < "compilation" < "single"/unknown): for equal title matches the
  // album version is the one that groups the listening statistics the way
  // users expect.
  const albumTypeRank = (item: SpotifyTrack): number =>
    item.album?.album_type === "album"
      ? 0
      : item.album?.album_type === "compilation"
        ? 1
        : 2;

  const preferAlbumRelease = (matches: SpotifyTrack[]): SpotifyTrack | null => {
    let best: SpotifyTrack | null = null;
    for (const match of matches) {
      if (!best || albumTypeRank(match) < albumTypeRank(best)) best = match;
    }
    return best;
  };

  const pickTrackMatch = (
    items: (SpotifyTrack | null)[],
    artistName: string,
    trackName: string,
  ): SpotifyTrack | null => {
    const wantedArtist = normalize(artistName);
    const candidates = items.filter(
      (item): item is SpotifyTrack =>
        !!item?.name &&
        !!item.artists?.some(
          (artist) => !!artist?.name && normalize(artist.name) === wantedArtist,
        ),
    );
    const wantedKey = trackKey(trackName);
    const exact = candidates.filter(
      (item) => trackKey(item.name!) === wantedKey,
    );
    if (exact.length) return preferAlbumRelease(exact);
    const looseKey = strippedExportKey(trackName);
    if (!looseKey || looseKey === wantedKey) return null;
    return preferAlbumRelease(
      candidates.filter((item) => trackKey(item.name!) === looseKey),
    );
  };

  const coverFromAlbum = (album?: SpotifyAlbum): SpotifyCover | null => {
    const albumUrl = album?.external_urls?.spotify;
    if (!albumUrl || !ALBUM_URL_PATTERN.test(albumUrl)) return null;
    const imageUrl = album?.images
      ?.map((image) => publicImageUrl(image?.url))
      .find((url) => !!url);
    return imageUrl ? { imageUrl, albumUrl } : null;
  };

  const coverFromTrack = (item: SpotifyTrack): SpotifyCover | null =>
    coverFromAlbum(item.album);

  const creditedArtists = (item: SpotifyTrack): string[] | null => {
    const names = [
      ...new Set(
        (item.artists ?? [])
          .map((artist) => artist?.name?.trim())
          .filter((name): name is string => !!name),
      ),
    ];
    return names.length ? names : null;
  };

  const searchCatalog = async (
    q: string,
    type: "track" | "artist",
    limit: number,
    patient = false,
  ): Promise<SpotifySearchResponse | null> => {
    if (!configured) {
      throw new SpotifyCatalogError(503, "Spotify catalog is not configured");
    }

    for (let renewed = false; ;) {
      const accessToken = await getToken();
      const releaseSlot = await acquireSearchSlot();
      try {
        return await send(
          () =>
            $fetch<SpotifySearchResponse>(SEARCH_URL, {
              retry: 0,
              timeout: REQUEST_TIMEOUT,
              headers: { Authorization: `Bearer ${accessToken}` },
              query: { q, type, market: countryCode, limit },
            }),
          true,
          patient,
        );
      } catch (error) {
        if (error instanceof RejectedTokenError) {
          if (token?.value === accessToken) token = undefined;
          if (!renewed) {
            renewed = true;
            continue;
          }
        }
        if (error instanceof SpotifyCatalogError && error.statusCode === 404) {
          return null;
        }
        throw error;
      } finally {
        releaseSlot();
      }
    }
  };

  // Direct item lookup by Spotify id: exact by construction, cheaper and
  // immune to the search-matching pitfalls (renamed titles, punctuation).
  // Shares the search slot limiter so bulk cover loads never stampede Spotify.
  const getCatalogItemById = async <T>(
    baseUrl: typeof TRACKS_URL | typeof ALBUMS_URL,
    itemId: string,
    patient = false,
  ): Promise<T | null> => {
    if (!configured) {
      throw new SpotifyCatalogError(503, "Spotify catalog is not configured");
    }

    for (let renewed = false; ;) {
      const accessToken = await getToken();
      const releaseSlot = await acquireSearchSlot();
      try {
        return await send(
          () =>
            $fetch<T, `https://${string}`>(`${baseUrl}/${itemId}`, {
              retry: 0,
              timeout: REQUEST_TIMEOUT,
              headers: { Authorization: `Bearer ${accessToken}` },
              query: { market: countryCode },
            }),
          true,
          patient,
          true,
        );
      } catch (error) {
        if (error instanceof RejectedTokenError) {
          if (token?.value === accessToken) token = undefined;
          if (!renewed) {
            renewed = true;
            continue;
          }
        }
        if (error instanceof SpotifyCatalogError && error.statusCode === 404) {
          return null;
        }
        throw error;
      } finally {
        releaseSlot();
      }
    }
  };

  // A positive cover derived from a catalog item is seeded under both its
  // track and album keys so enrichment, cover lookups and album artwork share
  // the same GET. Never seeds null: a miss elsewhere may still resolve later.
  const seedCoverCache = (track: CachedTrack): void => {
    if (!track.cover) return;
    if (track.id) {
      const coverKey = cacheStorageKey(`cover-id:${track.id}`);
      if (!readCache(coverKey)?.value) storeCache(coverKey, track.cover);
    }
    if (track.spotifyAlbumId) {
      const albumKey = cacheStorageKey(`album-cover:${track.spotifyAlbumId}`);
      if (!readCache(albumKey)?.value) storeCache(albumKey, track.cover);
    }
  };

  const projectTrack = (item: SpotifyTrack): CachedTrack => {
    const albumName = item.album?.name?.trim();
    const track: CachedTrack = {
      ...(item.id && TRACK_ID_PATTERN.test(item.id) ? { id: item.id } : {}),
      artists: creditedArtists(item) ?? [],
      cover: coverFromTrack(item),
      ...(albumName ? { albumName } : {}),
      ...(item.album?.id && TRACK_ID_PATTERN.test(item.album.id)
        ? { spotifyAlbumId: item.album.id }
        : {}),
    };
    seedCoverCache(track);
    return track;
  };

  const resolutionFromTrack = (
    track: CachedTrack | null,
  ): SpotifyTrackResolution | null =>
    track?.id && track.artists.length
      ? {
          id: track.id,
          artists: [...track.artists],
          ...(track.albumName ? { albumName: track.albumName } : {}),
          ...(track.spotifyAlbumId
            ? { spotifyAlbumId: track.spotifyAlbumId }
            : {}),
        }
      : null;

  const resolveTrackById = (
    trackId: string,
    patient: boolean,
  ): Promise<CachedTrack | null> =>
    cached(`track-id:${trackId}`, async () => {
      const track = await getCatalogItemById<SpotifyTrack>(
        TRACKS_URL,
        trackId,
        patient,
      );
      return track ? projectTrack(track) : null;
    });

  const findTrackById = async (
    trackId: string,
    {
      patient = false,
      artistName,
      trackName,
    }: { patient?: boolean; artistName?: string; trackName?: string } = {},
  ): Promise<SpotifyTrackResolution | null> => {
    if (!TRACK_ID_PATTERN.test(trackId)) return null;
    if (persistentCachePath) {
      await (persistentCacheLoad ??= loadPersistentCache());
    }
    if (artistName && trackName) {
      // Older snapshots only indexed searches by artist/title. Reuse that
      // exact, market-scoped entry only when it identifies the requested ID;
      // never run a search or substitute another edition on an ID lookup.
      const search = readCache(
        cacheStorageKey(trackSearchCacheKey(artistName, trackName)),
      );
      if (
        search &&
        (search.value as Partial<CachedTrack> | null)?.id === trackId &&
        seedTrackIdCache(search)
      ) {
        trimCache();
        schedulePersistentCacheWrite();
      }
    }
    return resolutionFromTrack(await resolveTrackById(trackId, patient));
  };

  const findAlbumCoverById = async (
    albumId: string,
  ): Promise<SpotifyCover | null> => {
    if (!TRACK_ID_PATTERN.test(albumId)) return null;
    return cached(`album-cover:${albumId}`, async () =>
      coverFromAlbum(
        (await getCatalogItemById<SpotifyAlbum>(ALBUMS_URL, albumId)) ??
          undefined,
      ),
    );
  };

  const findCoverById = async (
    trackId: string,
  ): Promise<SpotifyCover | null> => {
    if (!TRACK_ID_PATTERN.test(trackId)) return null;
    return cached(`cover-id:${trackId}`, async () => {
      return (await resolveTrackById(trackId, false))?.cover ?? null;
    });
  };

  const resolveCachedTrack = async (
    artistName: string,
    trackName: string,
    patient: boolean,
  ): Promise<CachedTrack | null> => {
    const artistTerm = searchTerm(artistName);
    const trackTerm = searchTerm(trackName);
    if (!artistTerm || !trackTerm) return null;
    return cached(trackSearchCacheKey(artistName, trackName), async () => {
      const response = await searchCatalog(
        `track:"${trackTerm}" artist:"${artistTerm}"`,
        "track",
        10,
        patient,
      );
      const item = pickTrackMatch(
        response?.tracks?.items ?? [],
        artistName,
        trackName,
      );
      if (!item) return null;
      return projectTrack(item);
    });
  };

  const findCover = async (
    artistName: string,
    trackName: string,
  ): Promise<SpotifyCover | null> => {
    return (
      (await resolveCachedTrack(artistName, trackName, false))?.cover ?? null
    );
  };

  const findArtistGenres = async (
    artistName: string,
    { patient = false }: { patient?: boolean } = {},
  ): Promise<SpotifyArtistGenres | null> => {
    const term = searchTerm(artistName);
    if (!term) return null;
    return cached(`genres:${normalize(artistName)}`, async () => {
      const response = await searchCatalog(
        `artist:"${term}"`,
        "artist",
        5,
        patient,
      );
      const wanted = normalize(artistName);
      const matches = (response?.artists?.items ?? []).filter(
        (artist): artist is SpotifyArtist =>
          typeof artist?.name === "string" && normalize(artist.name) === wanted,
      );
      if (matches.length !== 1) return null;
      const artist = matches[0];
      const artistUrl = artist?.external_urls?.spotify;
      if (
        !artistUrl ||
        !ARTIST_URL_PATTERN.test(artistUrl) ||
        !Array.isArray(artist?.genres)
      ) {
        return null;
      }
      const genres = [
        ...new Set(
          artist.genres
            .filter((genre) => typeof genre === "string")
            .map((genre) => genre.trim())
            .filter(Boolean),
        ),
      ];
      return genres.length ? { artistUrl, genres } : null;
    });
  };

  const resolveTrack = async (
    artistName: string,
    trackName: string,
    patient: boolean,
  ): Promise<SpotifyTrackResolution | null> => {
    return resolutionFromTrack(
      await resolveCachedTrack(artistName, trackName, patient),
    );
  };

  const findTrack = async (
    artistName: string,
    trackName: string,
    { patient = false }: { patient?: boolean } = {},
  ): Promise<SpotifyTrackResolution | null> => {
    return resolveTrack(artistName, trackName, patient);
  };

  const findTrackArtists = async (
    artistName: string,
    trackName: string,
    { patient = false }: { patient?: boolean } = {},
  ): Promise<string[] | null> => {
    return (
      (await resolveTrack(artistName, trackName, patient))?.artists ?? null
    );
  };

  const findTrackId = async (
    artistName: string,
    trackName: string,
    { patient = false }: { patient?: boolean } = {},
  ): Promise<string | null> => {
    return (await resolveTrack(artistName, trackName, patient))?.id ?? null;
  };

  return {
    flushCache,
    findAlbumCoverById,
    findCover,
    findCoverById,
    findArtistGenres,
    findTrack,
    findTrackById,
    findTrackArtists,
    findTrackId,
  };
};
