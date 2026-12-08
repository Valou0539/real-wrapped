// @vitest-environment node
// Node environment: these are pure server-side tests, and booting the Nuxt
// app would crash because useRuntimeConfig is mocked below.
import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicHistoryTrack } from "../../shared/types/music-history";

const fetchMock = vi.hoisted(() => vi.fn());
mockNuxtImport("$fetch", () => fetchMock);

const runtimeConfig = vi.hoisted(() => ({
  values: {
    spotifyClientId: "",
    spotifyClientSecret: "",
    spotifyMarket: "FR",
    historyGenres: "",
  },
}));
mockNuxtImport("useRuntimeConfig", () => () => runtimeConfig.values);

const spotifyLimitsMock = vi.hoisted(() => ({
  current: undefined as any,
}));
vi.mock(
  "../../server/services/spotify/request-limits",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../server/services/spotify/request-limits")
      >();
    return {
      ...actual,
      getSharedSpotifyRequestLimits: () => {
        spotifyLimitsMock.current ??= actual.createSpotifyRequestLimits(0);
        return spotifyLimitsMock.current;
      },
    };
  },
);

const ARTIST_URL = "https://open.spotify.com/artist/" + "b".repeat(22);

const token = () => ({ access_token: "tok", expires_in: 3600 });
const isToken = (url: string) => url.includes("accounts.spotify.com");
const artistItem = (name: string, genres: string[] = ["rock"]) => ({
  name,
  external_urls: { spotify: ARTIST_URL },
  genres,
});
const artistsPayload = (...items: unknown[]) => ({ artists: { items } });
const httpError = (
  status: number,
  headers: Record<string, string> = {},
  data?: unknown,
) =>
  Object.assign(new Error("secret upstream details"), {
    response: { status, headers: new Headers(headers) },
    data,
  });

const track = (artistName: string, trackName: string) => ({
  endTime: "2024-01-01 10:00",
  artistName,
  trackName,
  msPlayed: 1000,
});

interface SearchInit {
  query?: { q?: string };
}
const searchCalls = () =>
  fetchMock.mock.calls.filter(([url]) => !isToken(url as string));
const searchesFor = (artist: string) =>
  searchCalls().filter(([, init]) =>
    (init as SearchInit)?.query?.q?.includes(artist),
  );
const artistSearches = () =>
  searchCalls().filter(([, init]) =>
    (init as SearchInit)?.query?.q?.startsWith("artist:"),
  );
const trackSearches = () =>
  searchCalls().filter(([, init]) =>
    (init as SearchInit)?.query?.q?.startsWith("track:"),
  );
const trackItem = (name: string, artists: string[], album?: object) => ({
  id: "t".repeat(22),
  name,
  artists: artists.map((artist) => ({ name: artist })),
  ...(album ? { album } : {}),
});
const albumPayload = (name: string) => ({
  id: "c".repeat(22),
  name,
  images: [{ url: "https://i.scdn.co/image/abc" }],
  external_urls: {
    spotify: "https://open.spotify.com/album/" + "c".repeat(22),
  },
});
const tracksPayload = (...items: unknown[]) => ({ tracks: { items } });

// job.service.ts keeps a module-level Spotify catalog singleton (with a 24h
// cache), so each job is run through a fresh copy of the module: resetModules
// drops the singleton while vi.mock registrations survive. The jobs map lives
// on globalThis by design and is reset manually in beforeEach.
const importJobService = async () => {
  vi.resetModules();
  return import("../../server/services/enhance-history/job.service");
};

const runJob = async (tracks: MusicHistoryTrack[]) => {
  const service = await importJobService();
  const jobId = service.createJob(tracks);
  await service.startProcessing(jobId);
  return service.getJob(jobId);
};

beforeEach(() => {
  fetchMock.mockReset();
  spotifyLimitsMock.current = undefined;
  runtimeConfig.values.spotifyClientId = "id";
  runtimeConfig.values.spotifyClientSecret = "secret";
  runtimeConfig.values.spotifyMarket = "FR";
  runtimeConfig.values.historyGenres = "";
  (globalThis as Record<string, unknown>).__enhanceHistoryJobs = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("enhance-history job genre enrichment", () => {
  it("enriches tracks with Spotify artist genres and leaves unknown artists empty", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      if (init?.query?.q === 'artist:"Daft Punk"') {
        return artistsPayload(
          artistItem("Daft Punk", ["french house", "filter house"]),
        );
      }
      return artistsPayload();
    });

    const job = await runJob([
      track("Daft Punk", "One More Time"),
      track("Daft Punk", "Get Lucky"),
      track("Unknown Artist", "Whatever"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    expect(rows[0]?.genres).toEqual(["french house", "filter house"]);
    expect(rows[1]?.genres).toEqual(["french house", "filter house"]);
    expect(rows[2]?.genres).toEqual([]);
    // One search per unique artist, not per track.
    expect(artistSearches()).toHaveLength(2);
    expect(
      artistSearches().map(([, init]) => (init as SearchInit).query?.q),
    ).toEqual(['artist:"Daft Punk"', 'artist:"Unknown Artist"']);
  });

  it("prefers the admin catalog over Spotify, including explicit empty opt-outs", async () => {
    runtimeConfig.values.historyGenres = JSON.stringify({
      "Admin Artist": {
        genres: ["admin genre"],
        tracks: { "Silent Track": [] },
      },
    });
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      if (init?.query?.q === 'artist:"Spotify Artist"') {
        return artistsPayload(artistItem("Spotify Artist", ["spotted"]));
      }
      return artistsPayload();
    });

    const job = await runJob([
      track("Admin Artist", "Some Track"),
      track("Admin Artist", "Silent Track"),
      track("Spotify Artist", "Whatever"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    expect(rows[0]?.genres).toEqual(["admin genre"]);
    // Explicit empty opt-out: no Spotify fallback for this track.
    expect(rows[1]?.genres).toEqual([]);
    expect(rows[2]?.genres).toEqual(["spotted"]);
    // The admin-mapped artist is never searched for genres on Spotify.
    expect(artistSearches()).toHaveLength(1);
    expect(
      artistSearches().filter(([, init]) =>
        (init as SearchInit)?.query?.q?.includes("Admin Artist"),
      ),
    ).toHaveLength(0);
  });

  it("reaches progress 100 and preserves the original track fields", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isToken(url) ? token() : artistsPayload(),
    );
    const input = [
      {
        endTime: "2024-05-01 12:00",
        artistName: "A",
        trackName: "T1",
        msPlayed: 42000,
      },
      {
        endTime: "2024-05-02 13:30",
        artistName: "A",
        trackName: "T2",
        msPlayed: 24000,
      },
    ];

    const job = await runJob(input);

    expect(job?.status).toBe("completed");
    expect(job?.progress).toBe(100);
    expect(job?.result).toHaveLength(2);
    for (const [index, row] of (job?.result ?? []).entries()) {
      expect(row).toMatchObject({
        endTime: input[index]?.endTime,
        artistName: input[index]?.artistName,
        trackName: input[index]?.trackName,
        msPlayed: input[index]?.msPlayed,
      });
      expect(Array.isArray(row.genres)).toBe(true);
    }
  });

  it("completes with empty genres when Spotify searches fail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      // Track resolutions succeed empty so only the 5 artist lookups fail.
      if (init?.query?.q?.startsWith("track:")) return tracksPayload();
      // 403 is non-retryable even in patient mode, keeping this test fast.
      throw httpError(403);
    });

    const job = await runJob([
      track("A1", "T"),
      track("A2", "T"),
      track("A3", "T"),
      track("A4", "T"),
      track("A5", "T"),
    ]);

    expect(job?.status).toBe("completed");
    expect(job?.progress).toBe(100);
    expect(job?.error).toBeUndefined();
    expect(job?.result).toHaveLength(5);
    expect(job?.result?.every((row) => row.genres.length === 0)).toBe(true);
    // 5 errors stay under the consecutive-error threshold: everything was
    // attempted, nothing is skipped, and no error is rethrown into the job.
    // The first failures are sampled to the console for diagnosability,
    // capped at three lines per job.
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "Spotify enrichment lookup failed",
    );
    expect(artistSearches()).toHaveLength(5);
  });

  it("skips Spotify entirely when credentials are missing", async () => {
    runtimeConfig.values.spotifyClientId = "";
    runtimeConfig.values.spotifyClientSecret = "";

    const job = await runJob([
      track("A", "T"),
      track("B", "U"),
      track("A", "Duet (feat. Guest)"),
    ]);

    expect(job?.status).toBe("completed");
    expect(job?.progress).toBe(100);
    expect(job?.result?.every((row) => row.genres.length === 0)).toBe(true);
    expect(job?.result?.every((row) => !("artists" in row))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves title-tagged featuring artists once per unique pair", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q === 'artist:"Air"') {
        return artistsPayload(artistItem("Air", ["downtempo"]));
      }
      if (
        q.startsWith("track:") &&
        q.includes("All I Need (feat. Beth Hirsch)")
      ) {
        return tracksPayload(
          trackItem("All I Need (feat. Beth Hirsch)", ["Air", "Beth Hirsch"]),
        );
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });

    const job = await runJob([
      track("Air", "All I Need (feat. Beth Hirsch)"),
      track("Air", "All I Need (feat. Beth Hirsch)"),
      track("Air", "All I Need (feat. Beth Hirsch)"),
      track("Air", "Cherry Blossom Girl"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    // Every play of the resolved pair carries the full credited artist list
    // and the Spotify track id (the latter feeds playlist creation).
    for (const row of rows.slice(0, 3)) {
      expect(row.artists).toEqual(["Air", "Beth Hirsch"]);
      expect(row.spotifyTrackId).toBe("t".repeat(22));
    }
    // Unmatched tracks keep no resolved credits.
    expect(rows[3]).not.toHaveProperty("artists");
    // Genre enrichment still works alongside.
    expect(rows[0]?.genres).toEqual(["downtempo"]);
    // One track search per unique pair, not per play.
    const pairSearches = trackSearches().filter(([, init]) =>
      (init as SearchInit)?.query?.q?.includes("All I Need"),
    );
    expect(pairSearches).toHaveLength(1);
    expect(pairSearches[0]?.[1]?.query?.q).toBe(
      'track:"All I Need (feat. Beth Hirsch)" artist:"Air"',
    );
    // The featuring artist is never searched for genres: the only artist
    // search is for the export artist itself.
    expect(artistSearches()).toHaveLength(1);
    expect(artistSearches()[0]?.[1]?.query?.q).toBe('artist:"Air"');
  });

  it("resolves ft-tagged tracks and memoizes pairs per artist", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q.startsWith("track:") && q.includes("Collab ft. Partner")) {
        return tracksPayload(
          trackItem("Collab ft. Partner", [
            "Main Artist",
            "Partner",
            "Second Partner",
          ]),
        );
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });

    const job = await runJob([
      track("Main Artist", "Collab ft. Partner"),
      track("Other Artist", "Collab ft. Partner"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    // Strict matching keys the resolution per export artist: the same title
    // under another primary artist is a different pair.
    expect(rows[0]?.artists).toEqual([
      "Main Artist",
      "Partner",
      "Second Partner",
    ]);
    expect(rows[1]).not.toHaveProperty("artists");
    expect(trackSearches()).toHaveLength(2);
  });

  it("matches feat-tagged export titles against Spotify's untagged canonical title", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q.startsWith("track:") && q.includes("Duet")) {
        // Spotify's canonical title drops the "(feat. …)" tag entirely.
        return tracksPayload(trackItem("Duet", ["Artist", "Guest"]));
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });

    const job = await runJob([
      track("Artist", "Duet (feat. Guest)"),
      track("Artist", "Unknown (feat. Nobody)"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    expect(rows[0]?.artists).toEqual(["Artist", "Guest"]);
    expect(rows[1]).not.toHaveProperty("artists");
    expect(trackSearches()).toHaveLength(2);
  });

  it("resolves bracketed soundtrack titles despite punctuation differences", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q.startsWith("track:") && q.includes("Guns for Hire")) {
        // Canonical Spotify spelling uses a dash where the export has parens.
        return tracksPayload(
          trackItem(
            "Guns for Hire - from the series Arcane League of Legends",
            ["Woodkid", "Arcane", "League of Legends"],
          ),
        );
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });

    const job = await runJob([
      track(
        "Woodkid",
        "Guns for Hire (from the series Arcane League of Legends)",
      ),
      track("Woodkid", "Iron"),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    expect(rows[0]?.artists).toEqual([
      "Woodkid",
      "Arcane",
      "League of Legends",
    ]);
    // Unmatched tracks keep no resolved credits.
    expect(rows[1]).not.toHaveProperty("artists");
    expect(
      trackSearches().filter(([, init]) =>
        (init as SearchInit)?.query?.q?.includes("Guns for Hire"),
      ),
    ).toHaveLength(1);
  });

  it("reports monotonic progress while resolving tracks before artist genres", async () => {
    const pending: { q: string; resolve: (value: unknown) => void }[] = [];
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      return await new Promise((resolve) => {
        pending.push({ q: init?.query?.q ?? "", resolve });
      });
    });

    const service = await importJobService();
    const jobId = service.createJob([
      track("Artist One", "Plain One"),
      track("Artist Two", "Plain Two"),
      track("Artist One", "Duet (feat. Guest)"),
      track("Artist Two", "Collab ft. Partner"),
    ]);
    const processing = service.startProcessing(jobId);

    await vi.waitFor(() => expect(pending).toHaveLength(4));
    expect(pending.every(({ q }) => q.startsWith("track:"))).toBe(true);
    expect(service.getJob(jobId)?.progress).toBe(0);

    const answer = (q: string, payload: unknown) => {
      const index = pending.findIndex((entry) => entry.q === q);
      expect(index).toBeGreaterThanOrEqual(0);
      pending.splice(index, 1)[0].resolve(payload);
    };

    const trackAnswers = [
      ['track:"Plain One" artist:"Artist One"', tracksPayload()],
      ['track:"Plain Two" artist:"Artist Two"', tracksPayload()],
      [
        'track:"Duet (feat. Guest)" artist:"Artist One"',
        tracksPayload(trackItem("Duet (feat. Guest)", ["Artist One", "Guest"])),
      ],
      [
        'track:"Collab ft. Partner" artist:"Artist Two"',
        tracksPayload(
          trackItem("Collab ft. Partner", ["Artist Two", "Partner"]),
        ),
      ],
    ] as const;
    for (const [index, [q, payload]] of trackAnswers.entries()) {
      answer(q, payload);
      await vi.waitFor(() =>
        expect(service.getJob(jobId)?.progress).toBe(
          Math.floor(((index + 1) / 4) * 70),
        ),
      );
      if (index < 3) expect(artistSearches()).toHaveLength(0);
    }

    await vi.waitFor(() => expect(pending).toHaveLength(2));
    answer('artist:"Artist One"', artistsPayload(artistItem("Artist One")));
    await vi.waitFor(() => expect(service.getJob(jobId)?.progress).toBe(85));
    answer('artist:"Artist Two"', artistsPayload(artistItem("Artist Two")));
    await processing;
    const job = service.getJob(jobId);
    expect(job?.status).toBe("completed");
    expect(job?.progress).toBe(100);
    expect(job?.result?.[2]?.artists).toEqual(["Artist One", "Guest"]);
    expect(job?.result?.[3]?.artists).toEqual(["Artist Two", "Partner"]);
    expect(job?.result?.map(({ genres }) => genres)).toEqual(
      Array.from({ length: 4 }, () => ["rock"]),
    );
  });

  it("applies the consecutive-error stop rule across both work kinds", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string) => {
      if (isToken(url)) return token();
      // 403 is non-retryable even in patient mode, keeping this test fast.
      throw httpError(403);
    });

    // 1 artist lookup + 13 feat resolutions = 14 work units, all failing.
    const job = await runJob([
      track("A1", "Plain"),
      ...Array.from({ length: 13 }, (_, index) =>
        track("A1", `D${index + 1} (feat. X)`),
      ),
    ]);

    expect(job?.status).toBe("completed");
    expect(job?.error).toBeUndefined();
    expect(job?.result?.every((row) => row.genres.length === 0)).toBe(true);
    expect(job?.result?.every((row) => !("artists" in row))).toBe(true);
    // The first three failures are sampled individually, then a single
    // warning after 10 consecutive errors, and the remaining work is
    // skipped: with 4 workers, at most the 10 failures plus the 3 other
    // in-flight units can have started.
    expect(warn).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenLastCalledWith(
      expect.stringContaining("10 consecutive"),
    );
    // The job completed but is flagged partial so the year is not stamped.
    expect(job?.enrichmentPartial).toBe(true);
    expect(searchCalls().length).toBeLessThan(14);
    expect(artistSearches()).toHaveLength(0);
  });

  it("keeps distinct credited artist IDs and direct metadata when search quota is exhausted", async () => {
    const credited = { id: "b".repeat(22), name: " Ａrtist  Name " };
    const homonym = { id: "d".repeat(22), name: "Artist Name" };
    const guest = { id: "g".repeat(22), name: "Guest" };
    const trackIds = ["a", "b", "c"].map((letter) => letter.repeat(22));
    const creditsByTrack = new Map([
      [trackIds[0], [guest, credited]],
      [trackIds[1], [credited, guest]],
      [trackIds[2], [homonym]],
    ]);
    fetchMock.mockImplementation(async (url: string) => {
      if (isToken(url)) return token();
      const id = url.split("/").pop()!;
      if (url.includes("/tracks/")) {
        return {
          ...trackItem("Direct Song", [], albumPayload("Direct Album")),
          id,
          artists: creditsByTrack.get(id),
        };
      }
      if (url.includes("/artists/")) {
        if (id !== credited.id && id !== homonym.id) {
          throw new Error(`Unexpected artist ID ${id}`);
        }
        return {
          id,
          external_urls: { spotify: `https://open.spotify.com/artist/${id}` },
          genres: id === credited.id ? ["rock"] : ["jazz"],
        };
      }
      throw httpError(429, {}, { error: { reason: "QUOTA_EXCEEDED" } });
    });

    const direct = (id: string, msPlayed: number) => ({
      ...track("Artist Name", `Direct ${id}`),
      spotifyTrackId: id,
      msPlayed,
    });
    const service = await importJobService();
    const jobId = service.createJob([
      { ...track("Artist Name", "Quota Search"), msPlayed: 4_000 },
      { ...track("Artist Name", "Blocked Search"), msPlayed: 100 },
      ...trackIds.map((id, index) => direct(id, 3_000 - index * 1_000)),
    ]);
    await service.startProcessing(jobId);

    const job = service.getJob(jobId);
    expect(job?.status).toBe("completed");
    expect(job?.enrichmentPartial).toBe(true);
    expect(job?.spotifyLimited).toBe(true);
    expect(service.getJobState(jobId)?.spotifyLimited).toBe(true);
    // The first search reaches Spotify and sets the endpoint quota; the other
    // search-resolution units are rejected locally without another upstream hit.
    expect(trackSearches()).toHaveLength(1);
    expect(artistSearches()).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/tracks/")),
    ).toHaveLength(3);
    expect(
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes("/artists/")),
    ).toEqual(
      [credited.id, homonym.id].map(
        (id) => `https://api.spotify.com/v1/artists/${id}`,
      ),
    );
    expect(job?.result?.map(({ genres }) => genres)).toEqual([
      [],
      [],
      ["rock"],
      ["rock"],
      ["jazz"],
    ]);
    expect(job?.result?.[0]).not.toHaveProperty("spotifyTrackId");
    expect(job?.result?.[1]).not.toHaveProperty("spotifyTrackId");
    expect(job?.result?.[2]).toMatchObject({
      albumName: "Direct Album",
      spotifyAlbumId: "c".repeat(22),
      spotifyTrackId: "a".repeat(22),
      artists: ["Guest", "Ａrtist  Name"],
    });
    expect(job?.result?.[2]).not.toHaveProperty("artistCredits");
  });

  it("deduplicates normalized fallbacks but never substitutes them for a known ID", async () => {
    const artist = { id: "b".repeat(22), name: "Artist" };
    const homonym = { id: "c".repeat(22), name: "Artist" };
    const guest = { id: "g".repeat(22), name: "Guest" };
    const trackIds = ["x", "y", "z"].map((letter) => letter.repeat(22));
    const creditsByTrack = new Map([
      [trackIds[0], [artist]],
      [trackIds[1], [artist, homonym]],
      [trackIds[2], [guest]],
    ]);
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const id = url.split("/").pop()!;
      if (url.includes("/tracks/")) return { id, artists: creditsByTrack.get(id) };
      if (url === `https://api.spotify.com/v1/artists/${artist.id}`) {
        return { genres: [] };
      }
      if (init?.query?.q === 'artist:"Artist"') {
        return artistsPayload(artistItem("Artist", ["pop"]));
      }
      throw new Error(`Unexpected request: ${url} ${init?.query?.q ?? ""}`);
    });

    const job = await runJob(
      trackIds.map((id, index) => ({
        ...track(index === 2 ? " ＡRTIST " : "Artist", `Song ${index}`),
        spotifyTrackId: id,
      })),
    );
    expect(job?.result?.map(({ genres }) => genres)).toEqual([
      [],
      ["pop"],
      ["pop"],
    ]);
    expect(searchCalls().slice(3).map(([url]) => url)).toEqual([
      `https://api.spotify.com/v1/artists/${artist.id}`,
      "https://api.spotify.com/v1/search",
    ]);
  });

  it("stops pulling new work once a processing job is cancelled", async () => {
    const pending: { resolve: (value: unknown) => void }[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      if (isToken(url)) return token();
      return await new Promise((resolve) => pending.push({ resolve }));
    });

    const service = await importJobService();
    const jobId = service.createJob([
      track("A1", "Plain"),
      ...Array.from({ length: 10 }, (_, index) =>
        track("A1", `D${index + 1} (feat. X)`),
      ),
    ]);
    const processing = service.startProcessing(jobId);

    // The 4 workers pick up the first units and hang inside Spotify.
    await vi.waitFor(() => expect(pending).toHaveLength(4));
    expect(service.cancelJob(jobId)).toBe(true);
    expect(service.getJob(jobId)).toBeUndefined();

    // In-flight lookups settle, but no further unit is ever started.
    pending.forEach(({ resolve }) => resolve(tracksPayload()));
    await processing;
    expect(searchCalls()).toHaveLength(4);
  });

  it("cancels a pending job but refuses completed or missing ones", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (isToken(url)) return token();
      return artistsPayload();
    });

    const service = await importJobService();
    const pendingId = service.createJob([track("A1", "Plain")]);
    expect(service.cancelJob(pendingId)).toBe(true);
    expect(service.getJob(pendingId)).toBeUndefined();
    expect(service.cancelJob(pendingId)).toBe(false);

    const completedId = service.createJob([track("A2", "Plain")]);
    await service.startProcessing(completedId);
    expect(service.getJob(completedId)?.status).toBe("completed");
    expect(service.cancelJob(completedId)).toBe(false);
    expect(service.getJob(completedId)).toBeDefined();
  });

  it("limits active jobs per IP", async () => {
    const service = await importJobService();
    service.createJob([track("A1", "Plain")], "203.0.113.10");

    expect(() =>
      service.createJob([track("A2", "Plain")], "203.0.113.10"),
    ).toThrow(service.JobQueueFullError);
    expect(() =>
      service.createJob([track("A3", "Plain")], "203.0.113.11"),
    ).not.toThrow();
  });

  it("keeps the jobs map bounded under repeated creation", async () => {
    const service = await importJobService();

    for (let index = 0; index < 50; index++) {
      try {
        service.createJob([track("A", "Plain")], `203.0.113.${index + 1}`);
      } catch (error) {
        expect(error).toBeInstanceOf(service.JobQueueFullError);
      }
    }

    const jobs = globalThis.__enhanceHistoryJobs;
    expect(jobs.size).toBe(service.MAX_PENDING_JOBS);
    expect(jobs.size).toBeLessThanOrEqual(service.MAX_TRACKED_JOBS);
  });

  it("counts stored completed jobs toward the global capacity", async () => {
    const service = await importJobService();

    for (let index = 0; index < service.MAX_TRACKED_JOBS; index++) {
      const jobId = service.createJob(
        [track("A", "Plain")],
        `203.0.113.${index + 1}`,
      );
      const job = service.getJob(jobId);
      if (!job) throw new Error("missing job");
      job.status = "completed";
    }

    expect(globalThis.__enhanceHistoryJobs.size).toBe(service.MAX_TRACKED_JOBS);
    expect(() =>
      service.createJob([track("A", "Plain")], "203.0.113.99"),
    ).toThrow(service.JobQueueFullError);
  });

  it("expires completed jobs after the reduced retention delay", async () => {
    vi.useFakeTimers();
    try {
      runtimeConfig.values.spotifyClientId = "";
      runtimeConfig.values.spotifyClientSecret = "";
      const service = await importJobService();
      const jobId = service.createJob([track("A", "Plain")], "203.0.113.10");
      await service.startProcessing(jobId);

      expect(service.getJob(jobId)?.status).toBe("completed");
      expect(service.getJob(jobId)?.tracks).toHaveLength(0);
      vi.advanceTimersByTime(service.COMPLETED_JOB_CLEANUP_DELAY - 1);
      expect(service.getJob(jobId)).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(service.getJob(jobId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires error jobs and releases their input tracks", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const service = await importJobService();
      const jobId = service.createJob([track("A", "Plain")], "203.0.113.10");
      const job = service.getJob(jobId);
      if (!job) throw new Error("missing job");
      job.tracks.map = (() => {
        throw new Error("boom");
      }) as unknown as typeof job.tracks.map;

      await service.startProcessing(jobId);

      expect(service.getJob(jobId)?.status).toBe("error");
      expect(service.getJob(jobId)?.tracks).toHaveLength(0);
      vi.advanceTimersByTime(service.ERROR_JOB_CLEANUP_DELAY - 1);
      expect(service.getJob(jobId)).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(service.getJob(jobId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reserves track lookups when artists could exhaust the Spotify budget", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q.startsWith("track:") && q.includes("Most Played")) {
        return tracksPayload(
          trackItem(
            "Most Played",
            ["Last Artist"],
            albumPayload("Found Album"),
          ),
        );
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });
    const service = await importJobService();
    const tracks = Array.from(
      { length: service.MAX_SPOTIFY_ENRICHMENT_ITEMS + 10 },
      (_, index) => track(`Artist ${index + 1}`, "Plain"),
    );
    tracks.push({ ...track("Last Artist", "Most Played"), msPlayed: 10_000 });

    const jobId = service.createJob(tracks, "203.0.113.10");
    await service.startProcessing(jobId);

    const job = service.getJob(jobId);
    expect(job?.status).toBe("completed");
    expect(artistSearches()).toHaveLength(5_000);
    expect(trackSearches()).toHaveLength(10_000);
    expect(searchCalls()).toHaveLength(service.MAX_SPOTIFY_ENRICHMENT_ITEMS);
    expect(job?.result?.at(-1)).toMatchObject({
      albumName: "Found Album",
      spotifyAlbumId: "c".repeat(22),
    });
  });

  it("fits 2,882 artists and 10,656 tracks in a single job", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      return init?.query?.q?.startsWith("track:")
        ? tracksPayload()
        : artistsPayload();
    });

    const job = await runJob(
      Array.from({ length: 10_656 }, (_, index) =>
        track(`Artist ${index % 2_882}`, `Song ${index}`),
      ),
    );

    expect(job?.status).toBe("completed");
    expect(artistSearches()).toHaveLength(2_882);
    expect(trackSearches()).toHaveLength(10_656);
  });

  it("prioritizes total listening time regardless of featuring tags", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      return init?.query?.q?.startsWith("track:")
        ? tracksPayload()
        : artistsPayload();
    });
    await runJob([
      { ...track("Artist", "Duet (feat. Guest)"), msPlayed: 100 },
      { ...track("Artist", "Under Pressure"), msPlayed: 200 },
      { ...track("Artist", "Plain"), msPlayed: 150 },
      { ...track("Artist", "Plain"), msPlayed: 150 },
    ]);

    expect(trackSearches().map(([, init]) => init?.query?.q)).toEqual([
      'track:"Plain" artist:"Artist"',
      'track:"Under Pressure" artist:"Artist"',
      'track:"Duet (feat. Guest)" artist:"Artist"',
    ]);
  });

  it("keeps Spotify credits without a featuring tag or an input track ID", async () => {
    const title =
      "To Ashes and Blood - from the series Arcane League of Legends";
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      const q = init?.query?.q ?? "";
      if (q.startsWith("track:") && q.includes(title)) {
        return tracksPayload(
          trackItem(title, ["Arcane", "Woodkid"], albumPayload("The Album")),
        );
      }
      return q.startsWith("track:") ? tracksPayload() : artistsPayload();
    });

    const job = await runJob([
      track("Arcane", title),
      track("Arcane", title),
      track("Arcane", title),
    ]);

    expect(job?.status).toBe("completed");
    const rows = job?.result ?? [];
    for (const row of rows) {
      expect(row.albumName).toBe("The Album");
      expect(row.spotifyAlbumId).toBe("c".repeat(22));
      expect(row.spotifyTrackId).toBe("t".repeat(22));
      expect(row.artists).toEqual(["Arcane", "Woodkid"]);
    }
    // One resolution per unique pair, not per play.
    expect(trackSearches()).toHaveLength(1);
  });

  it("keeps a mismatching export album name without the resolved album id", async () => {
    fetchMock.mockImplementation(async (url: string, init?: SearchInit) => {
      if (isToken(url)) return token();
      if (init?.query?.q?.startsWith("track:")) {
        return tracksPayload(
          trackItem("Song", ["Artist"], albumPayload("Different Album")),
        );
      }
      return artistsPayload();
    });

    const job = await runJob([
      { ...track("Artist", "Song"), albumName: "Export Album" },
    ]);

    expect(job?.status).toBe("completed");
    const row = job?.result?.[0];
    // The export's own album title is authoritative: the Spotify album id of
    // a different album must not be attached to it.
    expect(row?.albumName).toBe("Export Album");
    expect(row).not.toHaveProperty("spotifyAlbumId");
  });

  it("resolves export-provided Spotify track ids directly, without searching", async () => {
    const extended = {
      ...track("Artist", "Song"),
      albumName: "The Album",
      spotifyTrackId: "t".repeat(22),
    };
    fetchMock.mockImplementation(async (url: string) => {
      if (isToken(url)) return token();
      if (url.includes("/tracks/")) {
        return trackItem("Song", ["Artist"], albumPayload("The Album"));
      }
      return artistsPayload();
    });

    const job = await runJob([extended]);

    expect(job?.status).toBe("completed");
    const row = job?.result?.[0];
    expect(row?.albumName).toBe("The Album");
    expect(row?.spotifyAlbumId).toBe("c".repeat(22));
    expect(row?.spotifyTrackId).toBe("t".repeat(22));
    // An authoritative export id also ships the credited artist list.
    expect(row?.artists).toEqual(["Artist"]);
    // Direct id lookups never go through the search endpoint.
    expect(trackSearches()).toHaveLength(0);
  });
});
