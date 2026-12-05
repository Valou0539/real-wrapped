import { describe, expect, it } from "vitest";
import type { EnhancedMusicHistoryTrack } from "../../shared/types/music-history";
import {
  buildWrappedSearchIndex,
  findWrappedEntryBySlug,
  findWrappedSearchEntry,
  getWrappedEntryTracks,
  searchWrappedIndex,
  wrappedEntitySlug,
} from "~/utils/wrappedSearch";

const track = (
  artistName: string,
  trackName: string,
  msPlayed: number,
  genres = ["Pop"],
  endTime = "2025-01-15 12:00",
): EnhancedMusicHistoryTrack => ({
  artistName,
  trackName,
  msPlayed,
  genres,
  endTime,
  cover: "",
});

const history = [
  track("Élodie", "Même titre", 60000, ["Pop", "Rock"]),
  track("Élodie", "Même titre", 60000, ["Pop", "Rock"]),
  track("Élodie", "Autre chanson", 10000, ["Jazz"]),
  track("Other Artist", "Même titre", 200000, ["Jazz"]),
  track("Élodie", "February only", 300000, ["Rock"], "2025-02-15 12:00"),
];

describe("wrapped search", () => {
  it("ranks the full scope by listening time, not play count", () => {
    const index = buildWrappedSearchIndex(history);

    expect(index.tracks.map((item) => [item.trackName, item.rank])).toEqual([
      ["February only", 1],
      ["Même titre", 2],
      ["Même titre", 3],
      ["Autre chanson", 4],
    ]);
    expect(index.tracks[2]?.playCount).toBe(2);
    expect(
      index.artists.map((item) => [item.artistName, item.msPlayed]),
    ).toEqual([
      ["Élodie", 430000],
      ["Other Artist", 200000],
    ]);
    expect(index.genres[0]).toMatchObject({
      genreName: "Rock",
      msPlayed: 420000,
      rank: 1,
    });
  });

  it("finds title, artist and genre without case or accent sensitivity", () => {
    const index = buildWrappedSearchIndex(history);

    expect(
      searchWrappedIndex(index, "  ELODIE ").map((item) => item.type),
    ).toEqual(["track", "track", "track", "artist"]);
    expect(searchWrappedIndex(index, "MEME TITRE")).toHaveLength(2);
    expect(searchWrappedIndex(index, "rock")).toEqual([
      expect.objectContaining({ type: "genre", name: "Rock", rank: 1 }),
    ]);
    expect(searchWrappedIndex(index, "   ")).toEqual([]);
    expect(searchWrappedIndex(index, "missing")).toEqual([]);
  });

  it("distinguishes identical titles by artist when opening details", () => {
    const index = buildWrappedSearchIndex(history);
    const selection = {
      type: "track" as const,
      key: JSON.stringify(["Élodie", "Même titre"]),
    };

    expect(findWrappedSearchEntry(index, selection)).toMatchObject({
      subtitle: "Élodie",
      rank: 3,
      playCount: 2,
      msPlayed: 120000,
    });
    expect(getWrappedEntryTracks(index, selection)).toEqual([
      expect.objectContaining({
        artistName: "Élodie",
        trackName: "Même titre",
        overallRank: 3,
        msPlayed: 120000,
      }),
    ]);
  });

  it("aggregates spelling variants on the track detail page", () => {
    const rows = [
      track(
        "Arcane",
        "To Ashes and Blood - from the series Arcane League of Legends",
        58000,
      ),
      track(
        "Arcane",
        "To Ashes and Blood (from the series Arcane League of Legends)",
        31000,
      ),
    ];
    const index = buildWrappedSearchIndex(rows);
    const selection = {
      type: "track" as const,
      key: JSON.stringify([
        "Arcane",
        "To Ashes and Blood - from the series Arcane League of Legends",
      ]),
    };

    expect(index.tracks).toHaveLength(1);

    const tracks = getWrappedEntryTracks(index, selection);

    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      msPlayed: 89000,
      playCount: 2,
      overallRank: 1,
    });
  });

  it("preserves credits from every play when computing an album's top tracks", () => {
    const title =
      "To Ashes and Blood - from the series Arcane League of Legends";
    const album = {
      albumName: "Arcane Soundtrack",
      spotifyAlbumId: "a".repeat(22),
    };
    const index = buildWrappedSearchIndex([
      { ...track("Arcane", title, 30000), ...album },
      {
        ...track("Arcane", title, 31000),
        ...album,
        artists: ["Arcane", "Woodkid"],
      },
      {
        ...track(
          "Arcane",
          "To Ashes and Blood (from the series Arcane League of Legends)",
          23000,
        ),
        ...album,
        artists: ["Arcane", "League of Legends"],
      },
      track("Woodkid", "Solo", 52000),
      track("Other", title, 1000),
    ]);

    const expected = {
      msPlayed: 84000,
      playCount: 3,
      overallRank: 1,
      artists: ["Arcane", "Woodkid", "League of Legends"],
    };
    const albumRows = getWrappedEntryTracks(index, {
      type: "album",
      key: index.albums[0]!.key,
    });
    expect(albumRows).toHaveLength(1);
    expect(albumRows[0]).toMatchObject(expected);
    // Artist calculations remain based on their original credited plays.
    expect(
      findWrappedSearchEntry(index, { type: "artist", key: "Woodkid" }),
    ).toMatchObject({ msPlayed: 83000, playCount: 2 });
    expect(
      getWrappedEntryTracks(index, { type: "artist", key: "Other" })[0],
    ).toMatchObject({ msPlayed: 1000, playCount: 1 });
  });

  it("lists an artist's tracks with subgroup and overall positions", () => {
    const index = buildWrappedSearchIndex(history);
    const tracks = getWrappedEntryTracks(index, {
      type: "artist",
      key: "Élodie",
    });

    expect(
      tracks.map((item) => [item.trackName, item.rank, item.overallRank]),
    ).toEqual([
      ["February only", 1, 1],
      ["Même titre", 2, 3],
      ["Autre chanson", 3, 4],
    ]);
  });

  it("ranks and details artists credited only through feat resolutions", () => {
    const featHistory = [
      {
        ...track("Air", "All I Need (feat. Beth Hirsch)", 60000),
        artists: ["Air", "Beth Hirsch"],
      },
      track("Air", "Cherry Blossom Girl", 40000),
    ];
    const index = buildWrappedSearchIndex(featHistory);

    // Beth Hirsch appears in the artist rankings although no row names her
    // as the export (primary) artist.
    expect(
      index.artists.map((item) => [item.artistName, item.msPlayed]),
    ).toEqual([
      ["Air", 100000],
      ["Beth Hirsch", 60000],
    ]);
    // She is searchable and resolvable as an artist entry.
    expect(
      findWrappedSearchEntry(index, {
        type: "artist",
        key: "Beth Hirsch",
      }),
    ).toMatchObject({ name: "Beth Hirsch", msPlayed: 60000, playCount: 1 });

    // Her detail page lists the feat tracks she is credited on — and only
    // those, not the primary artist's solo plays.
    const tracks = getWrappedEntryTracks(index, {
      type: "artist",
      key: "Beth Hirsch",
    });
    expect(tracks.map((item) => [item.trackName, item.msPlayed])).toEqual([
      ["All I Need (feat. Beth Hirsch)", 60000],
    ]);

    // The primary artist's detail page is unchanged and covers both plays.
    expect(
      getWrappedEntryTracks(index, { type: "artist", key: "Air" }).map(
        (item) => item.trackName,
      ),
    ).toEqual(["All I Need (feat. Beth Hirsch)", "Cherry Blossom Girl"]);
  });

  it("carries credited artists on track entries only when present", () => {
    const index = buildWrappedSearchIndex([
      {
        ...track("Air", "All I Need (feat. Beth Hirsch)", 60000),
        artists: ["Air", "Beth Hirsch"],
      },
      track("Air", "Cherry Blossom Girl", 40000),
    ]);

    // The display list rides along the entry, but the subtitle stays the
    // primary artist for routing and cover lookups.
    expect(
      findWrappedSearchEntry(index, {
        type: "track",
        key: JSON.stringify(["Air", "All I Need (feat. Beth Hirsch)"]),
      }),
    ).toMatchObject({
      subtitle: "Air",
      artists: ["Air", "Beth Hirsch"],
    });

    const solo = findWrappedSearchEntry(index, {
      type: "track",
      key: JSON.stringify(["Air", "Cherry Blossom Girl"]),
    });
    expect(solo).toMatchObject({ subtitle: "Air" });
    expect(solo).not.toHaveProperty("artists");
  });

  it("resolves feat tracks by their primary artist slug, not the joined list", () => {
    const index = buildWrappedSearchIndex([
      {
        ...track("Air", "All I Need (feat. Beth Hirsch)", 60000),
        artists: ["Air", "Beth Hirsch"],
      },
    ]);
    const slug = "all-i-need-feat-beth-hirsch";

    // Track URLs are generated from the primary artist, so the entry must be
    // found by that slug — regression guard against routing on the joined
    // display list instead.
    expect(findWrappedEntryBySlug(index, "track", slug, "air")).toMatchObject({
      subtitle: "Air",
      artists: ["Air", "Beth Hirsch"],
    });
    expect(
      findWrappedEntryBySlug(index, "track", slug, "air-beth-hirsch"),
    ).toBeUndefined();
    expect(
      findWrappedEntryBySlug(index, "track", slug, "beth-hirsch"),
    ).toBeUndefined();
  });

  it("counts only plays tagged with the selected genre", () => {
    const index = buildWrappedSearchIndex([
      track("Artist", "Shared song", 90000, ["Rock"]),
      track("Artist", "Shared song", 60000, ["Jazz"]),
      track("Artist", "Jazz song", 200000, ["Jazz"]),
      track("Another artist", "Rock song", 100000, ["Rock"]),
    ]);
    const tracks = getWrappedEntryTracks(index, { type: "genre", key: "Rock" });

    expect(
      tracks.map((item) => [
        item.trackName,
        item.msPlayed,
        item.playCount,
        item.overallRank,
      ]),
    ).toEqual([
      ["Rock song", 100000, 1, 3],
      ["Shared song", 90000, 1, 2],
    ]);
  });

  it("respects the month for search, ranking and related tracks", () => {
    const index = buildWrappedSearchIndex(history, 0);

    expect(index.history).toHaveLength(4);
    expect(searchWrappedIndex(index, "February")).toEqual([]);
    expect(index.tracks[0]).toMatchObject({
      artistName: "Other Artist",
      rank: 1,
    });
    expect(
      getWrappedEntryTracks(index, { type: "artist", key: "Élodie" }).map(
        (item) => item.trackName,
      ),
    ).toEqual(["Même titre", "Autre chanson"]);
    expect(buildWrappedSearchIndex(history, 11).entries).toEqual([]);
  });

  it("searches past the displayed top 200 tracks", () => {
    const fullHistory = Array.from({ length: 205 }, (_, i) =>
      track(`Artist ${i}`, `Song ${i}`, 205 - i),
    );
    const index = buildWrappedSearchIndex(fullHistory);

    expect(searchWrappedIndex(index, "Song 204")).toEqual([
      expect.objectContaining({ type: "track", name: "Song 204", rank: 205 }),
    ]);
    expect(index.artists).toHaveLength(205);
  });

  it("slugifies names without spaces, slashes or accents", () => {
    expect(wrappedEntitySlug("Other Artist")).toBe("other-artist");
    expect(wrappedEntitySlug("AC/DC")).toBe("ac-dc");
    expect(wrappedEntitySlug("Élodie")).toBe("elodie");
    expect(wrappedEntitySlug("Même titre")).toBe("meme-titre");
    expect(wrappedEntitySlug("Hip-Hop/Rap")).toBe("hip-hop-rap");
    expect(wrappedEntitySlug("  !!!  ")).toBe("-");
  });

  it("resolves entries from slugs, including names with slashes", () => {
    const index = buildWrappedSearchIndex([
      ...history,
      track("AC/DC", "Back/In Black", 1000),
    ]);

    expect(findWrappedEntryBySlug(index, "artist", "ac-dc")).toMatchObject({
      name: "AC/DC",
    });
    expect(
      findWrappedEntryBySlug(index, "track", "back-in-black", "ac-dc"),
    ).toMatchObject({ name: "Back/In Black", subtitle: "AC/DC" });
    expect(
      findWrappedEntryBySlug(index, "track", "meme-titre", "other-artist"),
    ).toMatchObject({ subtitle: "Other Artist", rank: 2 });
    expect(findWrappedEntryBySlug(index, "artist", "elodie")).toMatchObject({
      name: "Élodie",
    });
    expect(
      findWrappedEntryBySlug(index, "track", "meme-titre", "wrong-artist"),
    ).toBeUndefined();
  });

  it("returns one names-only soundtrack album for twelve track performers", () => {
    const albumName =
      "Arcane League of Legends (Soundtrack from the Animated Series)";
    const rows = Array.from({ length: 12 }, (_, i) => ({
      ...track(`Performer ${i}`, `Song ${i}`, 1000),
      albumName,
    }));
    const index = buildWrappedSearchIndex(rows);
    const results = searchWrappedIndex(index, albumName).filter(
      (entry) => entry.type === "album",
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      name: albumName,
      msPlayed: 12000,
      playCount: 12,
      artists: rows.map((row) => row.artistName),
    });
    expect(searchWrappedIndex(index, "Performer 11")).toContainEqual(
      results[0],
    );
    expect(
      getWrappedEntryTracks(index, {
        type: "album",
        key: results[0]!.key,
      }),
    ).toHaveLength(12);
  });

  it("matches albums by title or artist and yields only that album's tracks", () => {
    const albumId = "a".repeat(22);
    const albumHistory = [
      {
        ...track("Élodie", "Intro", 50000),
        albumName: "First Album",
        spotifyAlbumId: albumId,
      },
      {
        ...track("Élodie", "Outro", 30000),
        albumName: "First Album",
        spotifyAlbumId: albumId,
      },
      {
        ...track("Élodie", "Single", 40000),
        albumName: "Second Album",
      },
      track("Élodie", "No album song", 20000),
    ];
    const index = buildWrappedSearchIndex(albumHistory);

    const byTitle = searchWrappedIndex(index, "first album");
    expect(byTitle).toEqual([
      expect.objectContaining({
        type: "album",
        name: "First Album",
        subtitle: "Élodie",
        rank: 1,
        spotifyAlbumId: albumId,
      }),
    ]);
    expect(
      searchWrappedIndex(index, "elodie").some(
        (entry) => entry.type === "album",
      ),
    ).toBe(true);

    const key = byTitle[0]!.key;
    const tracks = getWrappedEntryTracks(index, { type: "album", key });
    expect(tracks.map((item) => item.trackName).sort()).toEqual([
      "Intro",
      "Outro",
    ]);
    // A missing album key yields nothing rather than every track.
    expect(
      getWrappedEntryTracks(index, { type: "album", key: "missing" }),
    ).toEqual([]);
  });

  it("handles empty scopes and missing selections", () => {
    const index = buildWrappedSearchIndex([]);

    expect(index.entries).toEqual([]);
    expect(searchWrappedIndex(index, "song")).toEqual([]);
    expect(
      findWrappedSearchEntry(index, { type: "artist", key: "missing" }),
    ).toBeUndefined();
    expect(
      getWrappedEntryTracks(index, { type: "genre", key: "missing" }),
    ).toEqual([]);
  });
});
