import { describe, it, expect } from "vitest";
import {
  computeTopDate,
  computeDailyMsPlayed,
  computeHourlyMsPlayed,
  computeTopArtists,
  computeTopTracks,
  computeTopGenres,
} from "~/utils/wrapped";
import type { EnhancedMusicHistoryTrack } from "~/shared/types/music-history";

const createTrack = (
  overrides: Partial<EnhancedMusicHistoryTrack>,
): EnhancedMusicHistoryTrack => ({
  endTime: "2023-01-01T12:00:00Z",
  artistName: "Artist A",
  trackName: "Track 1",
  msPlayed: 100000, // 100s
  genres: ["Pop"],
  platform: "spotify",
  spotifyTrackUri: "spotify:track:1",
  isShuffle: false,
  isSkipped: false,
  timestamp: new Date("2023-01-01T12:00:00Z").getTime(),
  ...overrides,
});

describe("wrapped utils", () => {
  const history = [
    createTrack({
      endTime: "2023-01-01T10:00:00Z",
      msPlayed: 60000,
      artistName: "Artist A",
      trackName: "Track A1",
      genres: ["Pop", "Rock"],
    }),
    createTrack({
      endTime: "2023-01-01T14:00:00Z",
      msPlayed: 40000,
      artistName: "Artist A",
      trackName: "Track A1",
      genres: ["Pop", "Rock"],
    }),
    createTrack({
      endTime: "2023-01-02T10:00:00Z",
      msPlayed: 50000,
      artistName: "Artist B",
      trackName: "Track B1",
      genres: ["Jazz"],
    }),
    createTrack({
      endTime: "2023-01-02T12:00:00Z",
      msPlayed: 150000,
      artistName: "Artist B",
      trackName: "Track B2",
      genres: ["Jazz"],
    }),
  ];

  describe("computeTopDate", () => {
    it("identifies the day with most listening time", () => {
      // Day 1: 60k + 40k = 100k
      // Day 2: 50k + 150k = 200k
      const result = computeTopDate(history);
      expect(result).toBeDefined();
      expect(result?.day).toBe("2023-01-02");
      expect(result?.msPlayed).toBe(200000);
    });

    it("returns undefined for empty history", () => {
      expect(computeTopDate([])).toBeUndefined();
    });
  });

  describe("computeDailyMsPlayed", () => {
    it("aggregates msPlayed per day", () => {
      const result = computeDailyMsPlayed(history);
      expect(result).toEqual({
        "2023-01-01": 100000,
        "2023-01-02": 200000,
      });
    });

    it("returns empty object for empty history", () => {
      expect(computeDailyMsPlayed([])).toEqual({});
    });
  });

  describe("computeHourlyMsPlayed", () => {
    it("aggregates msPlayed per local hour", () => {
      const result = computeHourlyMsPlayed(history);
      expect(result).toHaveLength(24);

      history.forEach((track) => {
        const hour = new Date(track.endTime).getHours();
        const expected = history
          .filter((t) => new Date(t.endTime).getHours() === hour)
          .reduce((acc, t) => acc + t.msPlayed, 0);
        expect(result[hour]).toBe(expected);
      });
    });

    it("returns 24 zeros for empty history", () => {
      const result = computeHourlyMsPlayed([]);
      expect(result).toHaveLength(24);
      expect(result.every((v) => v === 0)).toBe(true);
    });
  });

  describe("computeTopArtists", () => {
    it("ranks artists by msPlayed", () => {
      // Artist A: 100k
      // Artist B: 200k
      const result = computeTopArtists(history);
      expect(result).toHaveLength(2);
      expect(result[0].artistName).toBe("Artist B");
      expect(result[0].msPlayed).toBe(200000);
      expect(result[1].artistName).toBe("Artist A");
    });

    it("calculates playCount correctly", () => {
      const result = computeTopArtists(history);
      // Artist A: 2 plays
      // Artist B: 2 plays
      expect(result.find((a) => a.artistName === "Artist A")?.playCount).toBe(
        2,
      );
    });

    it("identifies most played track per artist", () => {
      const result = computeTopArtists(history);
      const artistB = result.find((a) => a.artistName === "Artist B");
      // Artist B has Track B1 (50k) and Track B2 (150k)
      expect(artistB?.mostPlayedTrack).toBe("Track B2");
    });

    it("credits every resolved artist of a feat play with the full listening time", () => {
      const featHistory = [
        createTrack({
          endTime: "2023-01-01T10:00:00Z",
          msPlayed: 60000,
          artistName: "Air",
          trackName: "All I Need (feat. Beth Hirsch)",
          artists: ["Air", "Beth Hirsch"],
        }),
        createTrack({
          endTime: "2023-01-02T10:00:00Z",
          msPlayed: 40000,
          artistName: "Air",
          trackName: "Cherry Blossom Girl",
        }),
        createTrack({
          endTime: "2023-01-03T10:00:00Z",
          msPlayed: 10000,
          artistName: "Beth Hirsch",
          trackName: "Alone Again",
        }),
      ];

      const result = computeTopArtists(featHistory);

      // No extra artist is invented beyond the credited ones.
      expect(result).toHaveLength(2);

      const air = result.find((a) => a.artistName === "Air");
      // 60k (feat) + 40k (solo): unchanged for the primary artist.
      expect(air?.msPlayed).toBe(100000);
      expect(air?.playCount).toBe(2);
      expect(air?.mostPlayedTrack).toBe("All I Need (feat. Beth Hirsch)");
      expect(air?.firstPlayDate).toBe("2023-01-01T10:00:00Z");

      const beth = result.find((a) => a.artistName === "Beth Hirsch");
      // The feat play counts in full for the featuring artist too: no split.
      expect(beth?.msPlayed).toBe(70000);
      expect(beth?.playCount).toBe(2);
      // Her most played track only accumulates over plays where she is
      // credited: the feat track (60k) beats her own solo track (10k).
      expect(beth?.mostPlayedTrack).toBe("All I Need (feat. Beth Hirsch)");
      // First play date includes the earlier feat play, not just her own.
      expect(beth?.firstPlayDate).toBe("2023-01-01T10:00:00Z");
    });

    it("does not credit primary-only plays to featuring artists", () => {
      const result = computeTopArtists([
        createTrack({
          msPlayed: 50000,
          artistName: "Air",
          trackName: "Cherry Blossom Girl",
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]?.artistName).toBe("Air");
      expect(result[0]?.msPlayed).toBe(50000);
      expect(result[0]?.playCount).toBe(1);
    });

    it("ignores an empty resolved artist list and falls back to the export artist", () => {
      const result = computeTopArtists([
        createTrack({
          msPlayed: 30000,
          artistName: "Air",
          trackName: "Untagged",
          artists: [],
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]?.artistName).toBe("Air");
      expect(result[0]?.msPlayed).toBe(30000);
    });

    it("counts a duplicated artist in the credited list only once per play", () => {
      const result = computeTopArtists([
        createTrack({
          msPlayed: 30000,
          artistName: "Air",
          trackName: "Duet",
          artists: ["Air", "Air", "Guest"],
        }),
      ]);

      expect(result.find((a) => a.artistName === "Air")?.playCount).toBe(1);
      expect(result.find((a) => a.artistName === "Air")?.msPlayed).toBe(30000);
      expect(result.find((a) => a.artistName === "Guest")?.playCount).toBe(1);
    });
  });

  describe("computeTopTracks", () => {
    it("ranks tracks by msPlayed", () => {
      const result = computeTopTracks(history);
      // Track B2: 150k
      // Track A1: 100k
      // Track B1: 50k
      expect(result[0].trackName).toBe("Track B2");
      expect(result[0].msPlayed).toBe(150000);
      expect(result[1].trackName).toBe("Track A1");
      expect(result[1].msPlayed).toBe(100000);
    });

    it("carries the credited artists list into the aggregated track", () => {
      const result = computeTopTracks([
        createTrack({
          endTime: "2023-01-01T10:00:00Z",
          msPlayed: 60000,
          artistName: "Air",
          trackName: "All I Need (feat. Beth Hirsch)",
          artists: ["Air", "Beth Hirsch"],
        }),
        createTrack({
          endTime: "2023-01-02T10:00:00Z",
          msPlayed: 40000,
          artistName: "Air",
          trackName: "All I Need (feat. Beth Hirsch)",
          artists: ["Air", "Beth Hirsch"],
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]?.artists).toEqual(["Air", "Beth Hirsch"]);
      expect(result[0]?.msPlayed).toBe(100000);
      expect(result[0]?.playCount).toBe(2);
    });

    it("leaves artists undefined for tracks without resolved credits", () => {
      const result = computeTopTracks(history);

      result.forEach((track) => {
        expect(track.artists).toBeUndefined();
      });
    });

    it("merges dash/parenthesis spelling variants of one song into a single track", () => {
      const result = computeTopTracks([
        createTrack({
          artistName: "Arcane",
          trackName:
            "To Ashes and Blood - from the series Arcane League of Legends",
          msPlayed: 58000,
          endTime: "2023-01-02T10:00:00Z",
        }),
        createTrack({
          artistName: "Arcane",
          trackName:
            "To Ashes and Blood (from the series Arcane League of Legends)",
          msPlayed: 31000,
          endTime: "2023-01-01T10:00:00Z",
          artists: ["Woodkid", "Arcane", "League of Legends"],
          spotifyTrackId: "t".repeat(22),
        }),
      ]);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        msPlayed: 89000,
        playCount: 2,
        firstPlayDate: "2023-01-01T10:00:00Z",
        artists: ["Woodkid", "Arcane", "League of Legends"],
        spotifyTrackId: "t".repeat(22),
      });
      // The displayed spelling is the most-played variant.
      expect(result[0]?.trackName).toBe(
        "To Ashes and Blood - from the series Arcane League of Legends",
      );
    });

    it("keeps same-title songs by different artists distinct", () => {
      const result = computeTopTracks([
        createTrack({ artistName: "Johnny Cash", trackName: "Hurt" }),
        createTrack({
          artistName: "Nine Inch Nails",
          trackName: "Hurt",
          msPlayed: 50000,
        }),
      ]);

      expect(result).toHaveLength(2);
    });
  });

  describe("computeTopGenres", () => {
    it("ranks genres by msPlayed", () => {
      // Pop: 100k (from A)
      // Rock: 100k (from A)
      // Jazz: 200k (from B)
      const result = computeTopGenres(history);
      expect(result[0].genreName).toBe("Jazz");
      expect(result[0].msPlayed).toBe(200000);
    });

    it("identifies most played artist per genre", () => {
      const result = computeTopGenres(history);
      const jazz = result.find((g) => g.genreName === "Jazz");
      expect(jazz?.mostPlayedArtist).toBe("Artist B");
    });
  });
});
