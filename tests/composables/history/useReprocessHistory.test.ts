import { describe, it, expect, beforeEach, vi } from "vitest";
import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { setActivePinia, createPinia } from "pinia";
import { useMusicHistoryStore } from "~/stores/musicHistoryStore";
import { indexedDbStorage } from "~/utils/indexedDbStorage";

vi.mock("~/utils/indexedDbStorage", () => ({
  indexedDbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    setItems: vi.fn(),
    removeItem: vi.fn(),
  },
}));

const mockExecute = vi.hoisted(() => vi.fn());

mockNuxtImport("useEnhanceHistoryRequest", () => () => ({
  execute: mockExecute,
}));

const createTrack = (
  endTime: string,
  extra: Record<string, unknown> = {},
) => ({
  endTime,
  artistName: "Artist",
  trackName: "Track",
  msPlayed: 180000,
  genres: ["pop"],
  cover: "",
  artists: ["Artist", "Guest"],
  spotifyAlbumId: "aaaaaaaaaaaaaaaaaaaaaa",
  ...extra,
});

const track2024 = createTrack("2024-03-01 10:00:00");
const track2025 = createTrack("2025-01-15 08:00:00", {
  albumName: "Album",
  spotifyTrackId: "bbbbbbbbbbbbbbbbbbbbbb",
});

describe("useReprocessHistory", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);
    mockExecute.mockResolvedValue({ jobId: "job-1" });
  });

  const loadArchive = async (
    store: ReturnType<typeof useMusicHistoryStore>,
    archive: Record<string, unknown[]>,
    versions?: Record<string, string>,
  ) => {
    vi.mocked(indexedDbStorage.getItem).mockImplementation(
      async (key: string) =>
        (key === "music-history-years"
          ? archive
          : key === "music-history-enrichment-versions"
            ? (versions ?? null)
            : null) as never,
    );
    await store.loadHistory();
  };

  it("resubmits only the selected year with projected minimal fields", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2024: [track2024], 2025: [track2025] });

    const { reprocess } = useReprocessHistory();
    await reprocess();

    expect(mockExecute).toHaveBeenCalledTimes(1);
    const body = mockExecute.mock.calls[0][0];
    // 2025 is the selected year; the 2024 archive is never sent.
    expect(body).toEqual([
      {
        endTime: track2025.endTime,
        artistName: "Artist",
        trackName: "Track",
        msPlayed: 180000,
        albumName: "Album",
        spotifyTrackId: "bbbbbbbbbbbbbbbbbbbbbb",
      },
    ]);
    // Credits, genres, covers and album ids are stripped.
    expect(body[0]).not.toHaveProperty("genres");
    expect(body[0]).not.toHaveProperty("cover");
    expect(body[0]).not.toHaveProperty("artists");
    expect(body[0]).not.toHaveProperty("spotifyAlbumId");

    expect(store.jobs["job-1"]).toBe(2025);
    expect(store.jobRevisions["job-1"]).toEqual({
      version: useAppConfig().serverEnrichmentVersion,
      automatic: true,
    });
    expect(store.isLoading).toBe(false);
  });

  it("drops single-like album identities so resolution re-searches them", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, {
      2025: [
        // Genuine album: identity stays authoritative and must survive.
        {
          ...track2025,
          albumName: "Arcane League of Legends",
          spotifyTrackId: "a".repeat(22),
        },
        // Single release titled exactly like the track: the pinned identity
        // would resolve back to the single forever, so it is dropped.
        {
          ...track2025,
          endTime: "2025-06-01T00:00:00.000Z",
          albumName: track2025.trackName,
          spotifyTrackId: "s".repeat(22),
        },
      ],
    });

    const { reprocess } = useReprocessHistory();
    await reprocess();

    const body = mockExecute.mock.calls[0]![0] as Record<string, unknown>[];
    expect(body[0]).toMatchObject({
      albumName: "Arcane League of Legends",
      spotifyTrackId: "a".repeat(22),
    });
    expect(body[1]).not.toHaveProperty("albumName");
    expect(body[1]).not.toHaveProperty("spotifyTrackId");
  });

  it("does not resubmit a year already stamped with the current version", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(
      store,
      { 2025: [track2025] },
      { 2025: useAppConfig().serverEnrichmentVersion },
    );

    const { reprocess } = useReprocessHistory();
    await reprocess();

    expect(mockExecute).not.toHaveBeenCalled();
    expect(store.jobs).toEqual({});
  });

  it("does not resubmit while a job is already pending for the year", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2025: [track2025] });
    store.jobs = { "job-0": 2025 };

    const { reprocess } = useReprocessHistory();
    await reprocess();

    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("does not resubmit while another year's job is still running", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2024: [track2024], 2025: [track2025] });
    // 2025 is selected and stale, but the 2024 re-enrichment must finish first.
    store.jobs = { "job-2024": 2024 };

    const { reprocess } = useReprocessHistory();
    await reprocess();

    expect(mockExecute).not.toHaveBeenCalled();

    // Once the running job is forgotten, the selected year is submittable.
    store.jobs = {};
    await reprocess();
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it("submits a stale year the user switches to", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(
      store,
      { 2024: [track2024], 2025: [track2025] },
      { 2025: useAppConfig().serverEnrichmentVersion },
    );
    expect(store.selectedYear).toBe(2025);

    const { reprocess } = useReprocessHistory();
    await reprocess();
    expect(mockExecute).not.toHaveBeenCalled();

    // Switching to the stale 2024 archive makes it submittable.
    store.selectYear(2024);
    await reprocess();
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(store.jobs["job-1"]).toBe(2024);
  });

  it("never resubmits a year twice in the same session", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2025: [track2025] });

    const { reprocess } = useReprocessHistory();
    await reprocess();
    expect(mockExecute).toHaveBeenCalledTimes(1);

    // The job completes partial (unstamped year) and is forgotten: the jobs
    // watcher refires reprocess, and it must not loop back into a fresh
    // submission. The retry is the next boot, not the next watcher tick.
    store.jobs = {};
    await reprocess();
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it("submits only once when reprocess runs concurrently", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2025: [track2025] });
    let resolveRequest: (value: { jobId: string }) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const { reprocess } = useReprocessHistory();
    const first = reprocess();
    const second = reprocess();
    resolveRequest!({ jobId: "job-1" });
    await Promise.all([first, second]);

    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(store.isLoading).toBe(false);
  });

  it("does nothing without a selected year or while importing", async () => {
    const store = useMusicHistoryStore();

    const { reprocess } = useReprocessHistory();
    await reprocess();
    expect(mockExecute).not.toHaveBeenCalled();

    await loadArchive(store, { 2025: [track2025] });
    store.isImporting = true;
    await reprocess();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("keeps the archive untouched and surfaces the error when the request fails", async () => {
    const store = useMusicHistoryStore();
    await loadArchive(store, { 2025: [track2025] });
    mockExecute.mockRejectedValueOnce(new Error("network"));

    const { reprocess } = useReprocessHistory();
    await reprocess();

    expect(store.importError).toBe("music-history.upload.errors.reprocess");
    // No stamp, no job: the next boot retries.
    expect(store.jobs).toEqual({});
    expect(store.jobRevisions).toEqual({});
    expect(store.enrichmentVersions).toEqual({});
    expect(indexedDbStorage.setItems).not.toHaveBeenCalled();
    expect(store.isLoading).toBe(false);
  });
});
