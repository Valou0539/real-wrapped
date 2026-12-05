import { describe, expect, it } from "vitest";
import type { EnhancedMusicHistoryTrack } from "../../shared/types/music-history";
import { buildWrappedAlbumIndex } from "../../app/utils/wrappedAlbums";

const id = "a".repeat(22);
const otherId = "b".repeat(22);

const track = (
  data: Partial<EnhancedMusicHistoryTrack>,
): EnhancedMusicHistoryTrack => ({
  artistName: "Artist",
  trackName: "Track",
  albumName: "Example",
  endTime: "2025-01-10 12:00",
  msPlayed: 100,
  genres: [],
  ...data,
});

describe("buildWrappedAlbumIndex", () => {
  it("ranks by total listening time, counts each play once and reports unknowns", () => {
    const rows = [
      track({ msPlayed: 100 }),
      track({ albumName: " example ", trackName: "Second", msPlayed: 200 }),
      track({ albumName: "Other", msPlayed: 80 }),
      track({ albumName: "Other", msPlayed: 80 }),
      track({ albumName: "Other", msPlayed: 80 }),
      track({ albumName: undefined, msPlayed: 900 }),
    ];
    const { albums, tracksByAlbum, playCount, unassignedPlayCount } =
      buildWrappedAlbumIndex(rows);

    expect(
      albums.map((a) => [a.albumName, a.msPlayed, a.playCount, a.rank]),
    ).toEqual([
      ["Example", 300, 2, 1],
      ["Other", 240, 3, 2],
    ]);
    expect(tracksByAlbum.get(albums[0]!.key)).toEqual(rows.slice(0, 2));
    expect({ playCount, unassignedPlayCount }).toEqual({
      playCount: 6,
      unassignedPlayCount: 1,
    });
  });

  it("uses the same album identity for names-only plays across months", () => {
    const rows = [
      track({ endTime: "2025-02-10 12:00" }),
      track({ endTime: "2025-01-10 12:00", spotifyAlbumId: id }),
    ];
    const annual = buildWrappedAlbumIndex(rows);
    const february = buildWrappedAlbumIndex(rows, 1);

    expect(annual.albums[0]).toMatchObject({
      spotifyAlbumId: id,
      playCount: 2,
      firstPlayDate: "2025-01-10 12:00",
    });
    expect(february.albums[0]).toMatchObject({
      key: annual.albums[0]!.key,
      spotifyAlbumId: id,
      playCount: 1,
    });
    expect(february.tracksByAlbum.get(annual.albums[0]!.key)).toEqual([
      rows[0],
    ]);
  });

  it("unifies a song's single-release plays into its album", () => {
    const singleId = "c".repeat(22);
    const rows = [
      track({
        trackName:
          "To Ashes and Blood - from the series Arcane League of Legends",
        albumName:
          "To Ashes and Blood (from the series Arcane League of Legends)",
        spotifyAlbumId: singleId,
        msPlayed: 100,
      }),
      track({
        trackName:
          "To Ashes and Blood (from the series Arcane League of Legends)",
        albumName: "Arcane League of Legends: Season 2",
        spotifyAlbumId: otherId,
        msPlayed: 200,
      }),
    ];

    const { albums, tracksByAlbum } = buildWrappedAlbumIndex(rows);

    expect(albums).toHaveLength(1);
    expect(albums[0]).toMatchObject({
      albumName: "Arcane League of Legends: Season 2",
      spotifyAlbumId: otherId,
      msPlayed: 300,
      playCount: 2,
    });
    expect(tracksByAlbum.get(albums[0]!.key)).toHaveLength(2);
  });

  it("groups compilation tracks across performers using an unambiguous album ID", () => {
    const albumName =
      "Arcane League of Legends (Soundtrack from the Animated Series)";
    const rows = [
      track({ artistName: "Woodkid", trackName: "Guns for Hire", albumName }),
      track({
        artistName: "Sting",
        trackName: "What Could Have Been",
        albumName,
        endTime: "2025-02-10 12:00",
      }),
      track({
        artistName: "Arcane",
        trackName: "Welcome to the Playground",
        albumName,
        spotifyAlbumId: id,
      }),
    ];

    const annual = buildWrappedAlbumIndex(rows);
    expect(annual.albums).toHaveLength(1);
    expect(annual.albums[0]).toMatchObject({
      key: `id:${id}`,
      spotifyAlbumId: id,
      msPlayed: 300,
      playCount: 3,
    });
    expect(annual.tracksByAlbum.get(`id:${id}`)).toEqual(rows);
    expect(buildWrappedAlbumIndex(rows, 1).albums).toEqual([
      expect.objectContaining({ key: `id:${id}`, playCount: 1, msPlayed: 100 }),
    ]);
    expect(rows[0]?.artistName).toBe("Woodkid");
    expect(rows[0]?.spotifyAlbumId).toBeUndefined();
  });

  it("keeps known homonymous editions and ambiguous unresolved tracks separate", () => {
    const rows = [
      track({ artistName: "First", spotifyAlbumId: id }),
      track({ artistName: "Second", spotifyAlbumId: otherId }),
      track({ artistName: "First", trackName: "Another song" }),
      track({ artistName: "Unknown", trackName: "Unresolved song" }),
    ];
    const { albums, tracksByAlbum } = buildWrappedAlbumIndex(rows);
    expect(albums).toHaveLength(3);
    expect(tracksByAlbum.get(`id:${id}`)).toEqual([rows[0], rows[2]]);
    expect(tracksByAlbum.get(`id:${otherId}`)).toEqual([rows[1]]);
    const unresolved = albums.find((album) => album.artistName === "Unknown");
    expect(unresolved).toMatchObject({ playCount: 1 });
    expect(unresolved?.spotifyAlbumId).toBeUndefined();
  });

  it("groups names-only compilation tracks across performers and months", () => {
    const rows = [
      track({ artistName: "Woodkid", endTime: "2025-01-10 12:00" }),
      track({ artistName: "Sting", endTime: "2025-02-10 12:00" }),
    ];
    const annual = buildWrappedAlbumIndex(rows);
    const february = buildWrappedAlbumIndex(rows, 1);
    expect(annual.albums).toHaveLength(1);
    expect(annual.albums[0]).toMatchObject({ playCount: 2, msPlayed: 200 });
    expect(february.albums[0]?.key).toBe(annual.albums[0]?.key);
    expect(annual.tracksByAlbum.get(annual.albums[0]!.key)).toEqual(rows);
    expect(annual.albums[0]?.artists).toEqual(["Woodkid", "Sting"]);
    expect(february.albums[0]?.artists).toEqual(["Sting"]);
  });

  it("lists each contributing performer once without rewriting track credits", () => {
    const rows = [
      track({ artistName: "Curtis Harding", spotifyAlbumId: id }),
      track({
        artistName: "Woodkid",
        spotifyAlbumId: id,
        artists: ["Woodkid", "Arcane"],
      }),
      track({ artistName: "Woodkid", spotifyAlbumId: id }),
    ];
    const { albums } = buildWrappedAlbumIndex(rows);
    expect(albums[0]?.artists).toEqual(["Curtis Harding", "Woodkid", "Arcane"]);
    expect(rows[0]?.artists).toBeUndefined();
    expect(rows[1]?.artists).toEqual(["Woodkid", "Arcane"]);
  });

  it("migrates single plays in month views exactly like the annual one", () => {
    const singleId = "c".repeat(22);
    const rows = [
      track({
        endTime: "2025-02-10 12:00",
        trackName: "Song",
        albumName: "Song",
        spotifyAlbumId: singleId,
        msPlayed: 100,
      }),
      track({
        endTime: "2025-01-10 12:00",
        trackName: "Song",
        albumName: "The Album",
        spotifyAlbumId: otherId,
        msPlayed: 200,
      }),
    ];

    const february = buildWrappedAlbumIndex(rows, 1);

    expect(february.albums).toHaveLength(1);
    expect(february.albums[0]).toMatchObject({
      albumName: "The Album",
      playCount: 1,
    });
  });

  it("keeps single-only editions distinct when no album version exists", () => {
    const singleA = "c".repeat(22);
    const singleB = "d".repeat(22);
    const { albums } = buildWrappedAlbumIndex([
      track({ trackName: "Song", albumName: "Song", spotifyAlbumId: singleA }),
      track({ trackName: "Song", albumName: "Song", spotifyAlbumId: singleB }),
    ]);

    expect(albums).toHaveLength(2);
  });

  it("keeps same-name Spotify editions distinct and never guesses an ambiguous ID", () => {
    const { albums } = buildWrappedAlbumIndex([
      track({ spotifyAlbumId: id }),
      track({ spotifyAlbumId: otherId }),
      track({ msPlayed: 300 }),
      track({ artistName: "Different artist", msPlayed: 200 }),
    ]);

    expect(albums).toHaveLength(4);
    expect(albums[0]).toMatchObject({ artistName: "Artist", playCount: 1 });
    expect(albums[0]?.spotifyAlbumId).toBeUndefined();
    expect(albums.slice(2).map((album) => album.spotifyAlbumId)).toEqual([
      id,
      otherId,
    ]);
  });
});
