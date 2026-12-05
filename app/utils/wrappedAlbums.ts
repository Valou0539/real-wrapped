import type { EnhancedMusicHistoryTrack } from "../../shared/types/music-history";
import { filterHistoryByMonth } from "./history";
import {
  computeTopTracks,
  normalizeTrackTitle,
  normalizedTrackKey,
} from "./wrapped";

export const computeAlbumTopTracks = (
  history: EnhancedMusicHistoryTrack[],
): TopTrack[] => {
  // Credits can be present on only one play or spelling variant of a song.
  // Keep them all in the album ranking without changing global aggregation.
  const credits = new Map<string, Set<string>>();
  for (const track of history) {
    if (!track.artists?.length) continue;
    const key = normalizedTrackKey(track.artistName, track.trackName);
    const artists = credits.get(key) ?? new Set<string>();
    track.artists.forEach((artist) => artists.add(artist));
    credits.set(key, artists);
  }
  return computeTopTracks(history).map((track) => {
    const artists = credits.get(
      normalizedTrackKey(track.artistName, track.trackName),
    );
    return artists ? { ...track, artists: [...artists] } : track;
  });
};

export interface RankedAlbum {
  key: string;
  albumName: string;
  artistName: string;
  /** Performers of the archived tracks, not Spotify's album-level credits. */
  artists: string[];
  spotifyAlbumId?: string;
  msPlayed: number;
  playCount: number;
  firstPlayDate: string;
  rank: number;
}

const normalize = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

const albumNameKey = (track: EnhancedMusicHistoryTrack) =>
  JSON.stringify([
    normalize(track.artistName),
    normalize(track.albumName ?? ""),
  ]);

// Singles and EPs are usually titled exactly like their lead track. The
// trailing-space prefix covers exports that tag the track title ("Song -
// Radio Edit" on the "Song" single).
export const isSingleLikeRelease = (
  trackName: string,
  albumName: string,
): boolean => {
  const song = normalizeTrackTitle(trackName);
  const album = normalizeTrackTitle(albumName);
  return !!album && (song === album || song.startsWith(album + " "));
};

export const buildWrappedAlbumIndex = (
  history: EnhancedMusicHistoryTrack[],
  month: number | "all" = "all",
) => {
  const idsByName = new Map<string, Set<string>>();
  const idsByTitle = new Map<string, Set<string>>();
  // Resolve identities against the whole year so album links survive a month change.
  for (const track of history) {
    if (!track.albumName?.trim() || !track.spotifyAlbumId) continue;
    const key = albumNameKey(track);
    const ids = idsByName.get(key) ?? new Set<string>();
    ids.add(track.spotifyAlbumId);
    idsByName.set(key, ids);
    const title = normalize(track.albumName);
    const titleIds = idsByTitle.get(title) ?? new Set<string>();
    titleIds.add(track.spotifyAlbumId);
    idsByTitle.set(title, titleIds);
  }

  const resolveAlbumId = (
    track: EnhancedMusicHistoryTrack,
  ): string | undefined => {
    if (track.spotifyAlbumId) return track.spotifyAlbumId;
    const artistIds = idsByName.get(albumNameKey(track));
    if (artistIds?.size === 1) return [...artistIds][0];
    // Compilation tracks have different performers. A unique title-to-ID
    // match can reconnect them, but competing editions must stay separate.
    const titleIds = idsByTitle.get(normalize(track.albumName ?? ""));
    return titleIds?.size === 1 ? [...titleIds][0] : undefined;
  };

  const albumGroupKey = (
    albumName: string,
    artistName: string,
    spotifyAlbumId?: string,
  ): string => {
    if (spotifyAlbumId) return `id:${spotifyAlbumId}`;
    const title = normalize(albumName);
    // Without any known ID, the album title is the only release-level
    // identity available. Track performers must not split a compilation.
    // If known editions compete, keep unresolved artist groups separate.
    return idsByTitle.has(title)
      ? `name:${JSON.stringify([normalize(artistName), title])}`
      : `name:${JSON.stringify([title])}`;
  };

  // A song is sometimes split between its single release and the album:
  // either because spelling variants resolved differently, or because Spotify
  // credits both editions of one recording. Singles share their title with
  // the song, albums do not — so when both exist, every play of the song is
  // unified into the album. Non-single editions (deluxe, compilations…) are
  // never merged together.

  interface AlbumIdentity {
    albumName: string;
    artistName: string;
    spotifyAlbumId?: string;
    msPlayed: number;
    singleLike: boolean;
  }

  // Identity totals accumulate over the whole year, like the id resolution
  // above, so a month view migrates exactly like the annual one.
  const identitiesByTrack = new Map<string, Map<string, AlbumIdentity>>();
  for (const track of history) {
    const albumName = track.albumName?.trim();
    if (!albumName) continue;
    const spotifyAlbumId = resolveAlbumId(track);
    const identityKey = albumGroupKey(
      albumName,
      track.artistName,
      spotifyAlbumId,
    );
    const trackKey = normalizedTrackKey(track.artistName, track.trackName);
    let identities = identitiesByTrack.get(trackKey);
    if (!identities) {
      identities = new Map();
      identitiesByTrack.set(trackKey, identities);
    }
    const identity = identities.get(identityKey);
    if (identity) {
      identity.msPlayed += track.msPlayed;
    } else {
      identities.set(identityKey, {
        albumName,
        artistName: track.artistName,
        ...(spotifyAlbumId ? { spotifyAlbumId } : {}),
        msPlayed: track.msPlayed,
        singleLike: isSingleLikeRelease(track.trackName, albumName),
      });
    }
  }

  const albumMigration = new Map<string, AlbumIdentity>();
  for (const [trackKey, identities] of identitiesByTrack) {
    const all = [...identities.values()];
    const albums = all.filter((identity) => !identity.singleLike);
    if (!albums.length || albums.length === all.length) continue;
    albumMigration.set(
      trackKey,
      albums.sort((a, b) => b.msPlayed - a.msPlayed)[0] as AlbumIdentity,
    );
  }

  const groups = new Map<string, Omit<RankedAlbum, "rank" | "artists">>();
  const tracksByAlbum = new Map<string, EnhancedMusicHistoryTrack[]>();
  let unassignedPlayCount = 0;
  const scoped =
    month === "all" ? history : filterHistoryByMonth(history, month);

  for (const track of scoped) {
    const albumName = track.albumName?.trim();
    if (!albumName) {
      unassignedPlayCount++;
      continue;
    }

    let id = resolveAlbumId(track);
    let displayName = albumName;
    let displayArtist = track.artistName;

    const migration = albumMigration.get(
      normalizedTrackKey(track.artistName, track.trackName),
    );
    if (migration && isSingleLikeRelease(track.trackName, albumName)) {
      displayName = migration.albumName;
      displayArtist = migration.artistName;
      id = migration.spotifyAlbumId;
    }

    const groupKey = albumGroupKey(displayName, displayArtist, id);
    const album = groups.get(groupKey);
    if (album) {
      album.msPlayed += track.msPlayed;
      album.playCount++;
      if (Date.parse(track.endTime) < Date.parse(album.firstPlayDate)) {
        album.firstPlayDate = track.endTime;
      }
      tracksByAlbum.get(groupKey)!.push(track);
    } else {
      groups.set(groupKey, {
        key: groupKey,
        albumName: displayName,
        artistName: displayArtist,
        ...(id ? { spotifyAlbumId: id } : {}),
        msPlayed: track.msPlayed,
        playCount: 1,
        firstPlayDate: track.endTime,
      });
      tracksByAlbum.set(groupKey, [track]);
    }
  }

  const albums = [...groups.values()]
    .sort(
      (a, b) =>
        b.msPlayed - a.msPlayed ||
        b.playCount - a.playCount ||
        a.key.localeCompare(b.key),
    )
    .map((album, index) => ({
      ...album,
      artists: [
        ...new Set(
          (tracksByAlbum.get(album.key) ?? []).flatMap((track) => [
            track.artistName,
            ...(track.artists ?? []),
          ]),
        ),
      ],
      rank: index + 1,
    }));
  return {
    albums,
    tracksByAlbum,
    unassignedPlayCount,
    playCount: scoped.length,
  };
};
