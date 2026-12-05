import type { EnhancedMusicHistoryTrack } from "../../shared/types/music-history";
import type { MusicHistoryTrack } from "../../shared/types/music-history";

const EXTENDED_TRACK_URI_PATTERN = /^spotify:track:([A-Za-z0-9]{22})$/;

/**
 * Parses one JSON music-history file. Supports the compact export format
 * (`endTime`/`artistName`/`trackName`/`msPlayed`) and Spotify's extended
 * streaming history (`ts`/`ms_played`/`master_metadata_*`). Returns null when
 * the input is not a non-empty array or contains malformed unrecognized rows.
 * Extended rows that are not music (episodes, or rows without a usable title
 * or artist) are skipped rather than rejected, so mixed podcasts/music files
 * still import their music. Only whitelisted fields are kept: privacy fields
 * like IP addresses or user agents never leave the parser.
 */
export const parseMusicHistoryContent = (
  value: unknown,
): MusicHistoryTrack[] | null => {
  if (!Array.isArray(value) || value.length === 0) return null;

  const tracks: MusicHistoryTrack[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") return null;
    const record = row as Record<string, unknown>;

    if (typeof record.endTime === "string") {
      if (
        typeof record.artistName !== "string" ||
        typeof record.trackName !== "string" ||
        typeof record.msPlayed !== "number"
      ) {
        return null;
      }
      tracks.push({
        endTime: record.endTime,
        artistName: record.artistName,
        trackName: record.trackName,
        msPlayed: record.msPlayed,
      });
      continue;
    }

    if (
      typeof record.ts === "string" &&
      typeof record.ms_played === "number" &&
      "master_metadata_track_name" in record &&
      "master_metadata_album_artist_name" in record
    ) {
      // Non-music rows (podcast episodes, audiobooks) or rows whose title or
      // artist is unusable are skipped, not fatal.
      const trackName = record.master_metadata_track_name;
      const artistName = record.master_metadata_album_artist_name;
      if (
        typeof trackName !== "string" ||
        !trackName.trim() ||
        typeof artistName !== "string" ||
        !artistName.trim()
      ) {
        continue;
      }
      const albumName = record.master_metadata_album_album_name;
      const uri = record.spotify_track_uri;
      const trackId =
        typeof uri === "string"
          ? EXTENDED_TRACK_URI_PATTERN.exec(uri)?.[1]
          : undefined;
      tracks.push({
        endTime: record.ts,
        artistName,
        trackName,
        msPlayed: record.ms_played,
        ...(typeof albumName === "string" && albumName.trim()
          ? { albumName: albumName.trim() }
          : {}),
        ...(trackId ? { spotifyTrackId: trackId } : {}),
      });
      continue;
    }

    return null;
  }

  return tracks;
};

/**
 * Reads a FileList of history exports into parsed tracks: the same parser as
 * the upload validator, applied per file. Files with invalid JSON or
 * unrecognized content are skipped like fileListToTypedObjects does.
 */
export const fileListToMusicHistoryTracks = async (
  files: FileList,
): Promise<MusicHistoryTrack[]> => {
  const fileArray: File[] = Array.from(files);
  if (!fileArray.length) return [];

  const results: MusicHistoryTrack[] = [];
  for (const file of fileArray) {
    const text = await file.text();
    try {
      const parsed = parseMusicHistoryContent(JSON.parse(text));
      if (parsed) results.push(...parsed);
    } catch (error) {
      console.error(`Invalid JSON in file: ${file.name}`, error);
    }
  }
  return results;
};

export const fileListToTypedObjects = async <T = unknown>(
  files: FileList,
): Promise<T[]> => {
  const fileArray: File[] = Array.from(files);
  if (!fileArray.length) return [];

  const results: T[] = [];

  for (const file of fileArray) {
    const text = await file.text();

    try {
      const parsed = JSON.parse(text) as T[];
      results.push(...parsed);
    } catch (error) {
      console.error(`Invalid JSON in file: ${file.name}`, error);
      continue;
    }
  }

  return results;
};

export const filterHistoryByMonth = (
  history: EnhancedMusicHistoryTrack[],
  month: number,
): EnhancedMusicHistoryTrack[] => {
  if (!history.length) return [];

  return history.filter((track) => {
    const date = new Date(track.endTime);
    return date.getMonth() === month;
  });
};
