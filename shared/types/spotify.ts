export interface SpotifyCover {
  imageUrl: string;
  albumUrl: string;
}

export interface SpotifyArtistGenres {
  artistUrl: string;
  genres: string[];
}

export interface SpotifyArtistCredit {
  id: string;
  name: string;
}

export interface SpotifyTrackResolution {
  id: string;
  artists: string[];
  artistCredits?: SpotifyArtistCredit[];
  albumName?: string;
  spotifyAlbumId?: string;
}
