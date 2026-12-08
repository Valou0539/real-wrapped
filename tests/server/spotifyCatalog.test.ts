// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSpotifyCatalog,
  SpotifyCatalogError,
  type SpotifyCatalogOptions,
} from "../../server/services/spotify/catalog.service";
import {
  createSpotifyRequestLimits,
} from "../../server/services/spotify/request-limits";

const fetchMock = vi.hoisted(() => vi.fn());
mockNuxtImport("$fetch", () => fetchMock);
const ALBUM = "https://open.spotify.com/album/" + "a".repeat(22);
const IMAGE = "https://i.scdn.co/image/abc";

let options: SpotifyCatalogOptions;
const token = (expires_in = 3600, access_token = "tok") => ({
  access_token,
  expires_in,
});
const item = (name: string, artist: string, extra = {}) => ({
  id: "t".repeat(22),
  name,
  artists: [{ name: artist }],
  album: {
    images: [{ url: IMAGE }],
    external_urls: { spotify: ALBUM },
    ...extra,
  },
});
const search = (...items: unknown[]) => ({ tracks: { items } });
const httpError = (
  status: number,
  headers: Record<string, string> = {},
  data?: unknown,
) =>
  Object.assign(new Error("secret request details"), {
    response: { status, headers: new Headers(headers) },
    data,
  });

const isToken = (url: string) => url.includes("accounts.spotify.com");
const tokenCalls = () => fetchMock.mock.calls.filter(([url]) => isToken(url));

beforeEach(() => {
  fetchMock.mockReset();
  options = {
    clientId: " id ",
    clientSecret: " secret ",
    market: "fr",
    requestLimits: createSpotifyRequestLimits(0),
  };
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createSpotifyCatalog", () => {
  it("sends credentials and a strict query, ignoring fuzzy results", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(
        search(
          item("Song (Live)", "Artist"),
          item("Song", "Other"),
          item(" SONG ", "artist"),
        ),
      );

    const cover = await createSpotifyCatalog(options).findCover(
      "Artist",
      "Song",
    );

    expect(cover).toEqual({ imageUrl: IMAGE, albumUrl: ALBUM });
    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe("https://accounts.spotify.com/api/token");
    expect(tokenInit.headers.Authorization).toBe(
      `Basic ${Buffer.from("id:secret").toString("base64")}`,
    );
    expect(tokenInit.body).toBe("grant_type=client_credentials");
    expect(tokenInit.retry).toBe(0);
    const [searchUrl, searchInit] = fetchMock.mock.calls[1];
    expect(searchUrl).toBe("https://api.spotify.com/v1/search");
    expect(searchInit.query).toEqual({
      q: 'track:"Song" artist:"Artist"',
      type: "track",
      market: "FR",
      limit: 10,
    });
    expect(searchInit.headers.Authorization).toBe("Bearer tok");
    expect(searchInit.retry).toBe(0);
  });

  it("returns null without a strict match or with unsafe media", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(search(item("Song 0", "Other")))
      .mockResolvedValueOnce(
        search(
          item("Song 1", "Artist", {
            images: [{ url: "https://evil.example/x.jpg" }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        search(
          item("Song 2", "Artist", {
            external_urls: { spotify: "https://evil.example/a" },
          }),
        ),
      )
      .mockResolvedValueOnce({});
    const catalog = createSpotifyCatalog(options);
    for (let i = 0; i < 4; i++) {
      expect(await catalog.findCover("Artist", `Song ${i}`)).toBeNull();
    }
  });

  it("fails with 503 when not configured", async () => {
    for (const bad of [
      { ...options, clientId: " " },
      { ...options, market: "FRA" },
    ]) {
      await expect(
        createSpotifyCatalog(bad).findCover("A", "B"),
      ).rejects.toMatchObject({ statusCode: 503 });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses the token and renews it proactively", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url) ? token(100, "tok") : search(),
    );
    const catalog = createSpotifyCatalog(options);
    await catalog.findCover("A", "B");
    await catalog.findCover("C", "D");
    expect(tokenCalls()).toHaveLength(1);

    vi.advanceTimersByTime(91_000);
    await catalog.findCover("E", "F");
    expect(tokenCalls()).toHaveLength(2);
  });

  it("caches covers and shares concurrent lookups for the same track", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url) ? token() : search(item("B", "A")),
    );
    const catalog = createSpotifyCatalog(options);

    const [first, second] = await Promise.all([
      catalog.findCover("A", "B"),
      catalog.findCover("A", "B"),
    ]);
    expect(first).toEqual(second);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await catalog.findCover("A", "B");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await catalog.findCover("A", "C");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shares one token request between concurrent calls", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url) ? token() : search(),
    );
    const catalog = createSpotifyCatalog(options);
    await Promise.all([
      catalog.findCover("A", "B"),
      catalog.findCover("C", "D"),
    ]);
    expect(tokenCalls()).toHaveLength(1);
  });

  it("renews the token once on 401 and gives up on a second 401", async () => {
    fetchMock
      .mockResolvedValueOnce(token(3600, "old"))
      .mockRejectedValueOnce(httpError(401))
      .mockResolvedValueOnce(token(3600, "new"))
      .mockResolvedValueOnce(search(item("Song", "Artist")));
    expect(
      await createSpotifyCatalog(options).findCover("Artist", "Song"),
    ).not.toBeNull();
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe("Bearer new");

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(401))
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(401));
    const catalog = createSpotifyCatalog(options);
    await expect(catalog.findCover("A", "B")).rejects.toMatchObject({
      statusCode: 502,
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    fetchMock
      .mockResolvedValueOnce(token(3600, "fresh"))
      .mockResolvedValueOnce(search());
    expect(await catalog.findCover("A", "B")).toBeNull();
    expect(tokenCalls()).toHaveLength(3);
  });

  it("sanitizes 403, 5xx, network and invalid token errors", async () => {
    const cases: [() => void, number][] = [
      [
        () =>
          fetchMock
            .mockResolvedValueOnce(token())
            .mockRejectedValueOnce(httpError(403)),
        502,
      ],
      [
        () =>
          fetchMock
            .mockResolvedValueOnce(token())
            .mockRejectedValueOnce(httpError(500)),
        503,
      ],
      [
        () =>
          fetchMock
            .mockResolvedValueOnce(token())
            .mockRejectedValueOnce(new Error("ECONNRESET")),
        503,
      ],
      [
        () =>
          fetchMock.mockResolvedValueOnce({ access_token: "", expires_in: 10 }),
        502,
      ],
      [
        () =>
          fetchMock.mockResolvedValueOnce({ access_token: "x", expires_in: 0 }),
        502,
      ],
      [() => fetchMock.mockRejectedValueOnce(httpError(400)), 502],
      [() => fetchMock.mockRejectedValueOnce(httpError(404)), 502],
    ];
    for (const [setup, status] of cases) {
      fetchMock.mockReset();
      setup();
      const error = await createSpotifyCatalog(options)
        .findCover("A", "B")
        .catch((e) => e);
      expect(error).toBeInstanceOf(SpotifyCatalogError);
      expect(error.statusCode).toBe(status);
      expect(error.message).not.toMatch(/secret|ECONNRESET/);
    }
  });

  it("treats a search 404 as no cover", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(404));
    expect(await createSpotifyCatalog(options).findCover("A", "B")).toBeNull();
  });

  it("honors Retry-After before retrying", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(429, { "retry-after": "1" }))
      .mockResolvedValueOnce(search(item("Song", "Artist")));
    const promise = createSpotifyCatalog(options).findCover("Artist", "Song");
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await promise).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shares the full Retry-After cooldown between distinct searches", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(429, { "retry-after": "35" }));
    const catalog = createSpotifyCatalog(options);
    const first = catalog.findCover("A", "B");
    await vi.advanceTimersByTimeAsync(0);
    const second = catalog.findCover("C", "D");
    fetchMock.mockImplementation(
      async (_url: string, init?: { query?: { q?: string } }) =>
        init?.query?.q?.includes('track:"B"')
          ? search(item("B", "A"))
          : search(item("D", "C")),
    );

    await vi.advanceTimersByTimeAsync(34_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.not.toBeNull();
    await expect(second).resolves.not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("returns distinct genres from the single exact artist match", async () => {
    const ARTIST = "https://open.spotify.com/artist/" + "b".repeat(22);
    const artist = (name: string, extra = {}) => ({
      name,
      external_urls: { spotify: ARTIST },
      genres: [" french house ", "filter house", "french house", " ", 3],
      ...extra,
    });
    const artists = (...items: unknown[]) => ({ artists: { items } });
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(
        artists(artist("Daft Punk Tribute"), artist(" daft  PUNK "), null),
      );
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findArtistGenres("Daft Punk")).toEqual({
      artistUrl: ARTIST,
      genres: ["french house", "filter house"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].query).toEqual({
      q: 'artist:"Daft Punk"',
      type: "artist",
      market: "FR",
      limit: 5,
    });

    const unusable = [
      (name: string) => artists(artist(name, { genres: undefined })),
      (name: string) => artists(artist(name, { genres: [] })),
      (name: string) => artists(artist(name), artist(name.toLowerCase())),
      (name: string) =>
        artists(
          artist(name, {
            external_urls: { spotify: "https://evil.example/artist/x" },
          }),
        ),
      () => artists(artist("Someone Else")),
      () => ({}),
    ];
    for (const [index, build] of unusable.entries()) {
      const name = `Daft Punk ${index}`;
      fetchMock.mockResolvedValueOnce(build(name));
      expect(await catalog.findArtistGenres(name)).toBeNull();
    }
  });

  it("seeds an exact name match over an ID miss without replacing or extending a positive hit", async () => {
    const id = "b".repeat(22);
    const artistUrl = `https://open.spotify.com/artist/${id}`;
    const nameMatch = (name: string, genre: string) => ({
      artists: {
        items: [
          { id, name, genres: [genre], external_urls: { spotify: artistUrl } },
        ],
      },
    });
    fetchMock
      .mockResolvedValueOnce(token(172_800))
      .mockResolvedValueOnce({ genres: [] })
      .mockResolvedValueOnce(nameMatch("Artist", "rock"))
      .mockResolvedValueOnce(nameMatch("Renamed Artist", "pop"));
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findArtistGenresById(id)).toBeNull();
    expect(await catalog.findArtistGenres("Artist")).toEqual({
      artistUrl,
      genres: ["rock"],
    });
    expect(await catalog.findArtistGenresById(id)).toEqual({
      artistUrl,
      genres: ["rock"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const day = 24 * 60 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(day - 1);
    expect(await catalog.findArtistGenres("Renamed Artist")).toEqual({
      artistUrl,
      genres: ["pop"],
    });
    expect(await catalog.findArtistGenresById(id)).toEqual({
      artistUrl,
      genres: ["rock"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(1);
    fetchMock.mockResolvedValueOnce({ genres: [] });
    await expect(catalog.findArtistGenresById(id)).resolves.toBeNull();
    expect(fetchMock.mock.lastCall?.[0]).toBe(
      `https://api.spotify.com/v1/artists/${id}`,
    );
  });

  it("propagates an artist quota error and retries the same ID after the cooldown", async () => {
    const id = "b".repeat(22);
    const artistUrl = `https://open.spotify.com/artist/${id}`;
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(
        httpError(
          429,
          { "retry-after": "2" },
          { error: { reason: "QUOTA_EXCEEDED" } },
        ),
      )
      .mockResolvedValueOnce({
        genres: ["rock"],
        external_urls: { spotify: artistUrl },
      });
    const catalog = createSpotifyCatalog(options);
    expect(await catalog.findArtistGenresById("invalid")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(catalog.findArtistGenresById(id)).rejects.toMatchObject({
        statusCode: 429,
        reason: "QUOTA_EXCEEDED",
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await catalog.findArtistGenresById(id)).toEqual({
      artistUrl,
      genres: ["rock"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns the full credited artist list for a strict track match", async () => {
    const multiArtist = (name: string, artists: string[]) => ({
      id: "t".repeat(22),
      name,
      artists: artists.map((artist) => ({ name: artist })),
      album: {
        images: [{ url: IMAGE }],
        external_urls: { spotify: ALBUM },
      },
    });
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      search(
        // Fuzzy candidates first: they must be skipped.
        item("All I Need", "Air"),
        multiArtist("All I Need (feat. Beth Hirsch)", ["Someone Else"]),
        // First strict match wins, with trimmed and deduped names.
        multiArtist(" all i need (feat. beth hirsch) ", [
          " Air ",
          "Air",
          "Beth Hirsch",
          "  ",
        ]),
        multiArtist("All I Need (feat. Beth Hirsch)", ["Air", "Ignored"]),
      ),
    );
    const catalog = createSpotifyCatalog(options);

    expect(
      await catalog.findTrackArtists("Air", "All I Need (feat. Beth Hirsch)"),
    ).toEqual(["Air", "Beth Hirsch"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].query).toEqual({
      q: 'track:"All I Need (feat. Beth Hirsch)" artist:"Air"',
      type: "track",
      market: "FR",
      limit: 10,
    });
  });

  it("returns null artists for fuzzy-only matches or missing artist overlap", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      // Track name does not exactly match.
      .mockResolvedValueOnce(search(item("Song 0 (Live)", "Artist")))
      // None of the credited artists is the export artist.
      .mockResolvedValueOnce(
        search({
          id: "t".repeat(22),
          name: "Song 1",
          artists: [{ name: "Other" }, { name: "Another" }],
        }),
      )
      // Empty search response.
      .mockResolvedValueOnce({});
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findTrackArtists("Artist", "Song 0")).toBeNull();
    expect(await catalog.findTrackArtists("Artist", "Song 1")).toBeNull();
    expect(await catalog.findTrackArtists("Artist", "Song 2")).toBeNull();
  });

  it("prefers the album release over the single for equal matches", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      // Search returns the single first, then the album version of the same
      // recording.
      .mockResolvedValueOnce(
        search(
          {
            ...item("Guns for Hire", "Woodkid", {
              album_type: "single",
              name: "Guns for Hire",
            }),
            id: "s".repeat(22),
          },
          {
            ...item("Guns for Hire", "Woodkid", {
              album_type: "album",
              name: "Arcane League of Legends",
            }),
            id: "a".repeat(22),
          },
        ),
      )
      // Compilation beats the single but loses to the album.
      .mockResolvedValueOnce(
        search(
          {
            ...item("Song", "Artist", { album_type: "single" }),
            id: "s".repeat(22),
          },
          {
            ...item("Song", "Artist", { album_type: "compilation" }),
            id: "c".repeat(22),
          },
        ),
      );
    const catalog = createSpotifyCatalog(options);

    const resolution = await catalog.findTrack("Woodkid", "Guns for Hire");
    expect(resolution?.id).toBe("a".repeat(22));
    expect(resolution?.albumName).toBe("Arcane League of Legends");

    const second = await catalog.findTrack("Artist", "Song");
    expect(second?.id).toBe("c".repeat(22));
  });

  it("caches track artists and shares concurrent lookups", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url)
        ? token()
        : search({
            id: "t".repeat(22),
            name: "Song",
            artists: [{ name: "Artist" }, { name: "Guest" }],
          }),
    );
    const catalog = createSpotifyCatalog(options);

    const [first, second] = await Promise.all([
      catalog.findTrackArtists("Artist", "Song"),
      catalog.findTrackArtists("Artist", "Song"),
    ]);
    expect(first).toEqual(["Artist", "Guest"]);
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Repeat lookups are served from the cache, even with different casing.
    expect(await catalog.findTrackArtists(" artist ", "SONG")).toEqual([
      "Artist",
      "Guest",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await catalog.findTrackArtists("Artist", "Other Song");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps the longer cooldown when 429 responses overlap", async () => {
    const rejectSearch: Array<(error: Error) => void> = [];
    fetchMock
      .mockResolvedValueOnce(token())
      .mockImplementation(
        () => new Promise((_, reject) => rejectSearch.push(reject)),
      );
    const catalog = createSpotifyCatalog(options);
    const first = catalog.findCover("A", "B");
    const second = catalog.findCover("C", "D");
    await vi.advanceTimersByTimeAsync(0);
    expect(rejectSearch).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    rejectSearch[0]!(httpError(429, { "retry-after": "30" }));
    rejectSearch[1]!(httpError(429, { "retry-after": "1" }));
    fetchMock.mockImplementation(
      async (_url: string, init?: { query?: { q?: string } }) =>
        init?.query?.q?.includes('track:"B"')
          ? search(item("B", "A"))
          : search(item("D", "C")),
    );

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.not.toBeNull();
    await expect(second).resolves.not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("uses a one-second fallback and stops after three 429 retries", async () => {
    fetchMock.mockResolvedValueOnce(token()).mockRejectedValue(httpError(429));
    const promise = createSpotifyCatalog(options)
      .findCover("A", "B")
      .catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await promise).toMatchObject({ statusCode: 429, retryAfter: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("blocks the search endpoint for the quota cooldown without retrying", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(
        httpError(429, {}, { error: { reason: "QUOTA_EXCEEDED" } }),
      );
    const catalog = createSpotifyCatalog(options);
    await expect(catalog.findCover("A", "B")).rejects.toMatchObject({
      statusCode: 429,
      retryAfter: 60,
      reason: "QUOTA_EXCEEDED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(catalog.findArtistGenres("C")).rejects.toMatchObject({
      statusCode: 429,
      reason: "QUOTA_EXCEEDED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(59_999);
    await expect(catalog.findCover("X", "Y")).rejects.toMatchObject({
      statusCode: 429,
      reason: "QUOTA_EXCEEDED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    fetchMock.mockResolvedValueOnce(search());
    expect(await catalog.findCover("C", "D")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses the exact quota Retry-After and leaves direct endpoints available", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(
        httpError(
          429,
          { "retry-after": "5" },
          { error: { reason: "QUOTA_EXCEEDED" } },
        ),
      );
    const catalog = createSpotifyCatalog(options);
    await expect(catalog.findCover("A", "B")).rejects.toMatchObject({
      statusCode: 429,
      retryAfter: 5,
      reason: "QUOTA_EXCEEDED",
    });

    fetchMock.mockResolvedValueOnce(item("Song", "Artist"));
    await expect(
      catalog.findCoverById("t".repeat(22)),
    ).resolves.not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(4_999);
    await expect(catalog.findCover("C", "D")).rejects.toMatchObject({
      statusCode: 429,
      reason: "QUOTA_EXCEEDED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    fetchMock.mockResolvedValueOnce(search());
    expect(await catalog.findCover("C", "D")).toBeNull();
  });

  it("spaces concurrent requests through the real shared limiter", async () => {
    const limits = createSpotifyRequestLimits();
    const start = Date.now();
    const times: number[] = [];
    const request = async () => {
      times.push(Date.now() - start);
    };
    const requests = [
      limits.run("search", request),
      limits.run("search", request),
      limits.run("search", request),
    ];

    await vi.advanceTimersByTimeAsync(0);
    expect(times).toEqual([0]);
    await vi.advanceTimersByTimeAsync(99);
    expect(times).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(times).toEqual([0, 100]);
    await vi.advanceTimersByTimeAsync(100);
    expect(times).toEqual([0, 100, 200]);
    await Promise.all(requests);
  });

  it("honors an HTTP-date Retry-After header", async () => {
    const limits = createSpotifyRequestLimits(0);
    let calls = 0;
    const promise = limits.run("search", async () => {
      calls++;
      if (calls === 1) {
        throw httpError(429, {
          "retry-after": new Date(Date.now() + 2000).toUTCString(),
        });
      }
      return "ok";
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toBe("ok");
    expect(calls).toBe(2);
  });

  it("matches track titles despite punctuation differences", async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      search({
        id: "t".repeat(22),
        name: "Guns for Hire - from the series Arcane League of Legends",
        artists: [
          { name: "Woodkid" },
          { name: "Arcane" },
          { name: "League of Legends" },
        ],
      }),
    );
    const catalog = createSpotifyCatalog(options);

    expect(
      await catalog.findTrackArtists(
        "Woodkid",
        "Guns for Hire (from the series Arcane League of Legends)",
      ),
    ).toEqual(["Woodkid", "Arcane", "League of Legends"]);
  });

  it("matches feat-tagged export titles against untagged canonical titles", async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      search({
        id: "t".repeat(22),
        name: "Duet",
        artists: [{ name: "Artist" }, { name: "Guest" }],
      }),
    );
    const catalog = createSpotifyCatalog(options);

    expect(
      await catalog.findTrackArtists("Artist", "Duet (feat. Guest)"),
    ).toEqual(["Artist", "Guest"]);
  });

  it("does not match a plain export title against a live or acoustic variant", async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      search({
        id: "t".repeat(22),
        name: "Song (Acoustic)",
        artists: [{ name: "Artist" }],
      }),
    );
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findTrackArtists("Artist", "Song")).toBeNull();
  });

  it("patient mode waits out long cooldowns instead of failing fast", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(429, { "retry-after": "20" }))
      .mockResolvedValueOnce(
        search({
          id: "t".repeat(22),
          name: "Song",
          artists: [{ name: "Artist" }, { name: "Guest" }],
        }),
      );
    const catalog = createSpotifyCatalog(options);

    const promise = catalog.findTrackArtists("Artist", "Song", {
      patient: true,
    });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await promise).toEqual(["Artist", "Guest"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("patient mode retries transient server errors", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(504))
      .mockResolvedValueOnce(
        search({
          id: "t".repeat(22),
          name: "Song",
          artists: [{ name: "Artist" }, { name: "Guest" }],
        }),
      );
    const catalog = createSpotifyCatalog(options);

    const promise = catalog.findTrackArtists("Artist", "Song", {
      patient: true,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await promise).toEqual(["Artist", "Guest"]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("fetches the cover directly by Spotify track id without searching", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(item("Song", "Artist"));

    const cover = await createSpotifyCatalog(options).findCoverById(
      "t".repeat(22),
    );

    expect(cover).toEqual({ imageUrl: IMAGE, albumUrl: ALBUM });
    const [trackUrl, trackInit] = fetchMock.mock.calls[1];
    expect(trackUrl).toBe(
      `https://api.spotify.com/v1/tracks/${"t".repeat(22)}`,
    );
    expect(trackInit.query).toEqual({ market: "FR" });
    expect(trackInit.headers.Authorization).toBe("Bearer tok");
    expect(
      fetchMock.mock.calls.some(([url]) =>
        url.includes("api.spotify.com/v1/search"),
      ),
    ).toBe(false);
  });

  it("rejects malformed ids without any upstream call", async () => {
    const catalog = createSpotifyCatalog(options);
    expect(await catalog.findCoverById("../evil")).toBeNull();
    expect(await catalog.findCoverById("")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns null when the track id no longer exists upstream", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(404));
    expect(
      await createSpotifyCatalog(options).findCoverById("t".repeat(22)),
    ).toBeNull();
  });

  it("treats Spotify's 400 for unknown ids as a miss, without poisoning searches", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(400))
      .mockRejectedValueOnce(httpError(400));
    const catalog = createSpotifyCatalog(options);
    expect(await catalog.findCoverById("t".repeat(22))).toBeNull();
    // A 400 on an actual search stays an error: it means a malformed query,
    // which is a bug rather than a missing track.
    await expect(catalog.findCover("A", "B")).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  it("caches covers fetched by id and deduplicates concurrent lookups", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(item("Song", "Artist"));
    const catalog = createSpotifyCatalog(options);
    const [a, b] = await Promise.all([
      catalog.findCoverById("t".repeat(22)),
      catalog.findCoverById("t".repeat(22)),
    ]);
    expect(a).toEqual(b);
    await catalog.findCoverById("t".repeat(22));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renews the token once on a 401 track lookup", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(401))
      .mockResolvedValueOnce(token(3600, "tok2"))
      .mockResolvedValueOnce(item("Song", "Artist"));

    const cover = await createSpotifyCatalog(options).findCoverById(
      "t".repeat(22),
    );
    expect(cover).toEqual({ imageUrl: IMAGE, albumUrl: ALBUM });
    expect(tokenCalls()).toHaveLength(2);
  });

  it("non-patient lookups still fail fast on transient server errors", async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockRejectedValueOnce(httpError(503));
    await expect(
      createSpotifyCatalog(options).findTrackArtists("Artist", "Song"),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one search between track, cover and id lookups of the same pair", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url)
        ? token()
        : search({
            ...item("Song", "Artist"),
            artists: [{ name: "Artist" }, { name: "Guest" }],
          }),
    );
    const catalog = createSpotifyCatalog(options);

    const [track, cover] = await Promise.all([
      catalog.findTrack("Artist", "Song"),
      catalog.findCover(" ARTIST ", "song"),
    ]);
    const byId = await catalog.findCoverById("t".repeat(22));

    expect(track).toEqual({ id: "t".repeat(22), artists: ["Artist", "Guest"] });
    expect(cover).toEqual({ imageUrl: IMAGE, albumUrl: ALBUM });
    expect(byId).toEqual(cover);
    expect(tokenCalls()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://api.spotify.com/v1/search",
    );
  });

  it("exposes album metadata on track resolution and seeds the album cover", async () => {
    const album = {
      id: "c".repeat(22),
      name: "The Album",
      images: [{ url: IMAGE }],
      external_urls: { spotify: ALBUM },
    };
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url)
        ? token()
        : search({
            id: "t".repeat(22),
            name: "Song",
            artists: [{ name: "Artist" }],
            album,
          }),
    );
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findTrack("Artist", "Song")).toEqual({
      id: "t".repeat(22),
      artists: ["Artist"],
      albumName: "The Album",
      spotifyAlbumId: "c".repeat(22),
    });
    expect(await catalog.findTrackById("t".repeat(22))).toEqual({
      id: "t".repeat(22),
      artists: ["Artist"],
      albumName: "The Album",
      spotifyAlbumId: "c".repeat(22),
    });
    // The album cover was seeded by the search resolution: no extra upstream
    // call is needed to serve it by album id.
    expect(await catalog.findAlbumCoverById("c".repeat(22))).toEqual({
      imageUrl: IMAGE,
      albumUrl: ALBUM,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolves a track directly by id with its album metadata", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url)
        ? token()
        : {
            id: "t".repeat(22),
            name: "Song",
            artists: [{ name: "Artist" }, { name: "Guest" }],
            album: {
              id: "c".repeat(22),
              name: "The Album",
              images: [{ url: IMAGE }],
              external_urls: { spotify: ALBUM },
            },
          },
    );
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findTrackById("t".repeat(22))).toEqual({
      id: "t".repeat(22),
      artists: ["Artist", "Guest"],
      albumName: "The Album",
      spotifyAlbumId: "c".repeat(22),
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      `https://api.spotify.com/v1/tracks/${"t".repeat(22)}`,
    );
    // The direct projection is shared: the cover lookup by id needs no new GET.
    expect(await catalog.findCoverById("t".repeat(22))).toEqual({
      imageUrl: IMAGE,
      albumUrl: ALBUM,
    });
    expect(await catalog.findAlbumCoverById("c".repeat(22))).toEqual({
      imageUrl: IMAGE,
      albumUrl: ALBUM,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fetches an album cover directly by album id when not seeded", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url)
        ? token()
        : {
            id: "c".repeat(22),
            name: "The Album",
            images: [{ url: IMAGE }],
            external_urls: { spotify: ALBUM },
          },
    );
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findAlbumCoverById("c".repeat(22))).toEqual({
      imageUrl: IMAGE,
      albumUrl: ALBUM,
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      `https://api.spotify.com/v1/albums/${"c".repeat(22)}`,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await catalog.findAlbumCoverById("../evil")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps pairs containing pipes distinct", async () => {
    fetchMock.mockImplementation(async (url: string, init: any) => {
      if (isToken(url)) return token();
      const q: string = init.query.q;
      return q === 'track:"C" artist:"A|B"'
        ? search({
            id: "a".repeat(22),
            name: "C",
            artists: [{ name: "A|B" }],
          })
        : search({
            id: "b".repeat(22),
            name: "B|C",
            artists: [{ name: "A" }],
          });
    });
    const catalog = createSpotifyCatalog(options);

    expect(await catalog.findTrackId("A|B", "C")).toBe("a".repeat(22));
    expect(await catalog.findTrackId("A", "B|C")).toBe("b".repeat(22));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  describe("persistent snapshot", () => {
    let directory: string;
    let cacheFilePath: string;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "spotify-catalog-"));
      cacheFilePath = join(directory, "nested", "catalog-cache.json");
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    const persistedOptions = () => ({ ...options, cacheFilePath });

    const storageKey = (key: string) =>
      createHash("sha256").update(`FR\n${key}`).digest("hex");

    it("deduplicates artist IDs independently of tracks and reloads both from v3", async () => {
      // Using the same ID in both resource namespaces checks key isolation.
      const id = "t".repeat(22);
      const artistUrl = `https://open.spotify.com/artist/${id}`;
      const artistResult = { artistUrl, genres: ["rock"] };
      const trackResult = {
        id,
        artists: ["Artist", "Guest", "Legacy"],
        artistCredits: [{ id, name: "Artist" }],
      };
      const api = "https://api.spotify.com/v1";
      fetchMock.mockImplementation(async (url: string) => {
        if (isToken(url)) return token();
        if (url === `${api}/artists/${id}`) {
          return {
            external_urls: { spotify: artistUrl },
            genres: [" rock ", "rock"],
          };
        }
        if (url === `${api}/search`) {
          return search({
            ...item("Song", "Artist"),
            artists: [
              { id, name: " Artist " },
              { id: "too-short", name: "Guest" },
              { name: "Legacy" },
              { id: "b".repeat(22), name: " " },
            ],
          });
        }
        throw new Error(`Unexpected upstream URL ${url}`);
      });
      const first = createSpotifyCatalog(persistedOptions());
      await expect(
        Promise.all([
          first.findArtistGenresById(id),
          first.findArtistGenresById(id),
          first.findTrack("Artist", "Song"),
        ]),
      ).resolves.toEqual([artistResult, artistResult, trackResult]);
      expect(await first.findTrackById(id)).toEqual(trackResult);
      const artistCalls = fetchMock.mock.calls.filter(
        ([url]) => url === `${api}/artists/${id}`,
      );
      expect(artistCalls).toHaveLength(1);
      expect(artistCalls[0][1]).not.toHaveProperty("query");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await first.flushCache();
      expect(JSON.parse(await readFile(cacheFilePath, "utf8")).version).toBe(4);

      fetchMock.mockClear();
      const reloaded = createSpotifyCatalog(persistedOptions());
      expect(await reloaded.findTrackById(id)).toEqual(trackResult);
      expect(await reloaded.findArtistGenresById(id)).toEqual(artistResult);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      "reuses a v3 search snapshot by ID with zero upstream calls (cached miss: %s)",
      async (cachedMiss) => {
        const title =
          "To Ashes and Blood - from the series Arcane League of Legends";
        fetchMock.mockImplementation(async (url: string) =>
          isToken(url)
            ? token()
            : search({
                id: "t".repeat(22),
                name: title,
                artists: [{ name: "Arcane" }, { name: "Woodkid" }],
                // Metadata remains reusable even without a cover.
                album: { id: "a".repeat(22), name: "Arcane Album" },
              }),
        );
        const first = createSpotifyCatalog(persistedOptions());
        const expected = await first.findTrack("Arcane", title);
        expect(expected).not.toHaveProperty("artistCredits");
        await first.flushCache();

        const snapshot = JSON.parse(await readFile(cacheFilePath, "utf8"));
        snapshot.version = 3;
        const idKey = storageKey(`track-id:${"t".repeat(22)}`);
        const originalExpiry = snapshot.entries[idKey].expiresAt;
        delete snapshot.entries[idKey];
        // Simulate the old format: only the search entry, optionally with a
        // failed direct lookup that must not hide a successful search.
        if (cachedMiss) {
          snapshot.entries[idKey] = { value: null, expiresAt: originalExpiry };
        }
        await writeFile(cacheFilePath, JSON.stringify(snapshot));
        vi.setSystemTime(new Date("2024-01-01T12:00:00Z"));
        fetchMock.mockReset();
        fetchMock.mockRejectedValue(new Error("no upstream expected"));

        const second = createSpotifyCatalog(persistedOptions());
        expect(
          await second.findTrackById("t".repeat(22), {
            artistName: "Arcane",
            trackName: title,
            patient: true,
          }),
        ).toEqual(expected);
        expect(fetchMock).not.toHaveBeenCalled();
        await second.flushCache();
        const migrated = JSON.parse(await readFile(cacheFilePath, "utf8"));
        expect(migrated.version).toBe(4);
        expect(migrated.entries[idKey].expiresAt).toBe(originalExpiry);
        expect(
          Object.keys(snapshot.entries).every(
            (key) =>
              key === idKey ||
              JSON.stringify(migrated.entries[key]) ===
                JSON.stringify(snapshot.entries[key]),
          ),
        ).toBe(true);

        // The persisted alias works after restart without artist/title hints.
        const third = createSpotifyCatalog(persistedOptions());
        expect(await third.findTrackById("t".repeat(22))).toEqual(expected);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it.each(["different ID", "expired", "different market"])(
      "does not reuse an incompatible search snapshot: %s",
      async (reason) => {
        fetchMock.mockImplementation(async (url: string) =>
          isToken(url) ? token() : search(item("Song", "Artist")),
        );
        const first = createSpotifyCatalog(persistedOptions());
        await first.findTrack("Artist", "Song");
        await first.flushCache();
        const snapshot = JSON.parse(await readFile(cacheFilePath, "utf8"));
        delete snapshot.entries[storageKey(`track-id:${"t".repeat(22)}`)];
        await writeFile(cacheFilePath, JSON.stringify(snapshot));
        if (reason === "expired") {
          vi.setSystemTime(new Date("2024-01-02T00:01:00Z"));
        }
        fetchMock.mockReset();
        const requestedId = (reason === "different ID" ? "u" : "t").repeat(22);
        fetchMock.mockImplementation(async (url: string) =>
          isToken(url)
            ? token()
            : { ...item("Song", "Artist"), id: requestedId },
        );
        const second = createSpotifyCatalog({
          ...persistedOptions(),
          ...(reason === "different market" ? { market: "GB" } : {}),
        });
        expect(
          await second.findTrackById(requestedId, {
            artistName: "Artist",
            trackName: "Song",
          }),
        ).toMatchObject({ id: requestedId });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1]?.[0]).toBe(
          `https://api.spotify.com/v1/tracks/${requestedId}`,
        );
        await second.flushCache();
      },
    );

    it("restores hits and misses on a new instance, then expires them", async () => {
      fetchMock.mockImplementation(async (url: string, init: any) => {
        if (isToken(url)) return token();
        return init.query.q.includes('"Hit"')
          ? search(item("Hit", "Artist"))
          : search();
      });
      const first = createSpotifyCatalog(persistedOptions());
      expect(await first.findCover("Artist", "Hit")).not.toBeNull();
      expect(await first.findCover("Artist", "Miss")).toBeNull();
      await first.flushCache();

      fetchMock.mockReset();
      fetchMock.mockRejectedValue(new Error("no upstream expected"));
      const second = createSpotifyCatalog(persistedOptions());
      expect(await second.findCover("Artist", "Hit")).toEqual({
        imageUrl: IMAGE,
        albumUrl: ALBUM,
      });
      expect(await second.findCoverById("t".repeat(22))).toEqual({
        imageUrl: IMAGE,
        albumUrl: ALBUM,
      });
      expect(await second.findCover("Artist", "Miss")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      fetchMock.mockReset();
      fetchMock.mockImplementation(async (url: string) =>
        isToken(url) ? token() : search(item("Miss", "Artist")),
      );
      vi.setSystemTime(new Date("2024-01-01T00:11:00Z"));
      expect(await second.findCover("Artist", "Miss")).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(await second.findCover("Artist", "Hit")).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.setSystemTime(new Date("2024-01-02T00:01:00Z"));
      await second.findCover("Artist", "Hit");
      expect(fetchMock.mock.calls.length).toBeGreaterThan(2);
    });

    it("invalidates and replaces a snapshot with another cache version", async () => {
      fetchMock.mockImplementation(async (url: string) =>
        isToken(url) ? token() : search(item("Song", "Artist")),
      );
      const seeding = createSpotifyCatalog(persistedOptions());
      await seeding.findCover("Artist", "Song");
      await seeding.flushCache();
      const snapshot = JSON.parse(await readFile(cacheFilePath, "utf8"));
      expect(Object.keys(snapshot.entries).length).toBeGreaterThan(0);
      await writeFile(
        cacheFilePath,
        JSON.stringify({ ...snapshot, version: 0 }),
      );

      fetchMock.mockReset();
      fetchMock.mockRejectedValue(httpError(503));
      const fresh = createSpotifyCatalog(persistedOptions());
      await expect(fresh.findCover("Artist", "Song")).rejects.toMatchObject({
        statusCode: 503,
      });

      const replaced = JSON.parse(await readFile(cacheFilePath, "utf8"));
      expect(replaced).toEqual({ version: 4, entries: {} });
    });

    it("keeps working from memory when the snapshot cannot be written", async () => {
      await writeFile(join(directory, "nested"), "not a directory");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      fetchMock.mockImplementation(async (url: string) =>
        isToken(url) ? token() : search(item("Song", "Artist")),
      );
      const catalog = createSpotifyCatalog(persistedOptions());
      expect(await catalog.findCover("Artist", "Song")).not.toBeNull();
      await catalog.flushCache();
      expect(await catalog.findCover("Artist", "Song")).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });
  });
});
