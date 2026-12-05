export interface SpotifyCover {
  imageUrl: string;
  albumUrl: string;
}

export interface SpotifyArtistGenres {
  artistUrl: string;
  genres: string[];
}

export interface SpotifyTrackResolution {
  id: string;
  artists: string[];
  albumName?: string;
  spotifyAlbumId?: string;
}
