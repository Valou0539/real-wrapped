export interface MusicHistoryTrack {
  endTime: string;
  artistName: string;
  trackName: string;
  msPlayed: number;
  /** Album title from an extended-format export, when present. */
  albumName?: string;
  /**
   * Spotify track id from an extended-format export, or resolved at import.
   * Absent when the track could not be resolved.
   */
  spotifyTrackId?: string;
}

export interface EnhancedMusicHistoryTrack extends MusicHistoryTrack {
  genres: string[];
  /**
   * Full credited artist list resolved from Spotify at import, present only
   * when resolution succeeded. Absent means legacy/unknown: consumers fall
   * back to `[artistName]`.
   */
  artists?: string[];
  /** Spotify album id resolved at import, when the album was matched. */
  spotifyAlbumId?: string;
  /** Legacy archive field, not emitted by new imports. */
  cover?: string;
}
