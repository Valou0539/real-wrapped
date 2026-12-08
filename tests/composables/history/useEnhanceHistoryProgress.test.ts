import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { defineComponent } from "vue";
import { mount } from "@vue/test-utils";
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

const mockProcessHistory = vi.hoisted(() => vi.fn());
const mockNavigateTo = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());
const mockToast = vi.hoisted(() => vi.fn());

vi.mock("primevue/usetoast", () => ({
  useToast: () => ({ add: mockToast }),
}));

mockNuxtImport("useMusicHistoryProcessor", () => () => ({
  processHistory: mockProcessHistory,
}));
mockNuxtImport("navigateTo", () => mockNavigateTo);
mockNuxtImport("useI18n", () => () => ({ t: (key: string) => key }));
mockNuxtImport("$fetch", () => mockFetch);

const POLLING_INTERVAL = 10000;

const createTrack = (endTime: string, trackName: string) => ({
  endTime,
  artistName: "Artist",
  trackName,
  msPlayed: 180000,
  genres: ["pop"],
  cover: "",
});

const track2024 = createTrack("2024-03-01 10:00:00", "Track 2024");
const track2025 = createTrack("2025-01-15 08:00:00", "Track 2025");

const completedState = (jobId: string) => ({
  jobId,
  status: "completed",
  progress: 100,
  result: [track2024, track2025],
});

const pendingForever = () => new Promise<never>(() => {});

const mountTracker = (jobId: string) => {
  const wrapper = mount(
    defineComponent({
      setup() {
        return useEnhanceHistoryProgress(jobId);
      },
      render: () => null,
    }),
  );
  return wrapper as typeof wrapper & {
    vm: { startTracking: () => void; error: string | undefined };
  };
};

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("useEnhanceHistoryProgress", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    vi.mocked(indexedDbStorage.setItem).mockResolvedValue(undefined);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);
    mockFetch.mockImplementation(pendingForever);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores a response that arrives after unmount", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };

    let resolveFetch: (value: unknown) => void = () => {};
    mockFetch.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFetch = resolve)),
    );

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    wrapper.unmount();

    resolveFetch(completedState("job-1"));
    await flush();

    expect(indexedDbStorage.setItem).not.toHaveBeenCalled();
    expect(indexedDbStorage.setItems).not.toHaveBeenCalled();
    expect(store.jobs["job-1"]).toBe(2025);
    expect(mockNavigateTo).not.toHaveBeenCalled();
  });

  it("ignores a response from a job removed before it arrives", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };

    let resolveFirst: (value: unknown) => void = () => {};
    mockFetch.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve)),
    );

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();

    store.jobs = { "job-2": 2024 };
    mountTracker("job-2").vm.startTracking();

    resolveFirst(completedState("job-1"));
    await flush();

    expect(indexedDbStorage.setItem).not.toHaveBeenCalled();
    expect(indexedDbStorage.setItems).not.toHaveBeenCalled();
    expect(store.jobs).toEqual({ "job-2": 2024 });

    wrapper.unmount();
  });

  it("saves the completed job under its year and keeps the other years", async () => {
    const store = useMusicHistoryStore();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    await store.saveYearHistory(2024, [track2024]);
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.setItem).mockResolvedValue(undefined);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);

    store.jobs = { "job-1": 2025 };
    store.isImporting = true;
    mockFetch.mockResolvedValueOnce(completedState("job-1"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(indexedDbStorage.setItem).toHaveBeenCalledWith(
      "music-history-years",
      { 2024: [track2024], 2025: [track2025] },
    );
    expect(mockProcessHistory).toHaveBeenCalledWith([track2025]);
    expect(store.isImporting).toBe(false);
    expect(store.jobs).toEqual({});
    expect(mockNavigateTo).toHaveBeenCalled();

    wrapper.unmount();
  });

  it("warns after a manual import when Spotify enrichment was limited", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: false },
    };
    store.isImporting = true;
    mockFetch.mockResolvedValueOnce({
      ...completedState("job-1"),
      enrichmentPartial: true,
      spotifyLimited: true,
    });

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(indexedDbStorage.setItem).toHaveBeenCalledWith(
      "music-history-years",
      { 2025: [track2025] },
    );
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "warn", life: 8000 }),
    );
    expect(String(mockToast.mock.calls[0]?.[0]?.summary)).toContain(
      "music-history.spotify.enrichment-partial",
    );
    expect(store.isImporting).toBe(false);
    expect(mockNavigateTo).toHaveBeenCalled();

    wrapper.unmount();
  });

  it("does not warn for an automatic limited enrichment", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    mockFetch.mockResolvedValueOnce({
      ...completedState("job-1"),
      enrichmentPartial: true,
      spotifyLimited: true,
    });

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(mockToast).not.toHaveBeenCalled();
    expect(mockNavigateTo).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it("keeps the job metadata and exposes the save error when storage rejects", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    vi.mocked(indexedDbStorage.setItem).mockRejectedValueOnce(
      new Error("quota exceeded"),
    );
    mockFetch.mockResolvedValueOnce(completedState("job-1"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(store.jobs["job-1"]).toBe(2025);
    expect(wrapper.vm.error).toBe("music-history.upload.errors.save-job");
    expect(mockNavigateTo).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it("forgets the job entirely when the server no longer knows it", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    const notFound = Object.assign(new Error("not found"), {
      response: { status: 404 },
    });
    mockFetch.mockRejectedValueOnce(notFound);

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // The entry is dropped: keeping it would shadow any future import of
    // the same year, and the job can never come back.
    expect(store.jobs).toEqual({});
    expect(wrapper.vm.error).toBe("music-history.upload.errors.fetch-job");

    wrapper.unmount();
  });

  it("keeps the job on transient polling failures", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    mockFetch.mockRejectedValueOnce(new Error("network"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(store.jobs["job-1"]).toBe(2025);
    expect(wrapper.vm.error).toBe("music-history.upload.errors.fetch-job");

    wrapper.unmount();
  });

  it("requests the job state only once while a request is pending", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await vi.advanceTimersByTimeAsync(POLLING_INTERVAL * 3);

    expect(mockFetch).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it("stamps an automatic job with its submitted version without navigating", async () => {
    const store = useMusicHistoryStore();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    await store.saveYearHistory(2025, [track2025]);
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);

    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    mockFetch.mockResolvedValueOnce(completedState("job-1"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // Archive and version stamp land in one atomic write…
    expect(indexedDbStorage.setItems).toHaveBeenCalledWith({
      "music-history-years": { 2025: [track2025] },
      "music-history-enrichment-versions": { 2025: "2.1.0" },
    });
    expect(store.enrichmentVersions).toEqual({ 2025: "2.1.0" });
    // …the job is forgotten once consumed…
    expect(store.jobs).toEqual({});
    expect(store.jobRevisions).toEqual({});
    // …but the user is never interrupted: no slideshow, no import flag.
    expect(mockNavigateTo).not.toHaveBeenCalled();
    expect(store.isImporting).toBe(false);
    // The job's year is the selected one, so statistics are recalculated.
    expect(mockProcessHistory).toHaveBeenCalledWith([track2025]);

    wrapper.unmount();
  });

  it("saves a partial enrichment without stamping the year", async () => {
    const store = useMusicHistoryStore();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    await store.saveYearHistory(2025, [track2025]);
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);

    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    mockFetch.mockResolvedValueOnce({
      ...completedState("job-1"),
      enrichmentPartial: true,
    });

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // The result is archived, but no version stamp lands beside it: the
    // year stays stale so the next boot retries the enrichment.
    expect(indexedDbStorage.setItem).toHaveBeenCalledWith(
      "music-history-years",
      { 2025: [track2025] },
    );
    expect(store.enrichmentVersions).toEqual({});

    wrapper.unmount();
  });

  it("does not recalculate statistics for an automatic job of another year", async () => {
    const store = useMusicHistoryStore();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    await store.saveYearHistory(2024, [track2024]);
    await store.saveYearHistory(2025, [track2025]);
    vi.clearAllMocks();
    vi.mocked(indexedDbStorage.getItem).mockResolvedValue(null);
    vi.mocked(indexedDbStorage.setItems).mockResolvedValue(undefined);
    store.selectYear(2025);

    store.jobs = { "job-1": 2024 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    mockFetch.mockResolvedValueOnce(completedState("job-1"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // The active year is 2025: the refreshed 2024 archive stays in the
    // background and the on-screen statistics are not recomputed.
    expect(store.selectedYear).toBe(2025);
    expect(mockProcessHistory).not.toHaveBeenCalled();
    expect(mockNavigateTo).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it("keeps polling an automatic job on transient failures", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    mockFetch.mockRejectedValueOnce(new Error("network"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // No error is surfaced and polling continues: the next tick re-fetches.
    expect(wrapper.vm.error).toBeUndefined();
    expect(store.jobs["job-1"]).toBe(2025);

    mockFetch.mockResolvedValueOnce(completedState("job-1"));
    await vi.advanceTimersByTimeAsync(POLLING_INTERVAL);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(store.jobs).toEqual({});

    wrapper.unmount();
  });

  it("forgets an automatic job when the save cannot commit", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: true },
    };
    vi.mocked(indexedDbStorage.setItems).mockRejectedValueOnce(
      new Error("quota exceeded"),
    );
    mockFetch.mockResolvedValueOnce(completedState("job-1"));

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    // The completed job is consumed server-side: keeping the entry would
    // block the requeue on next boot, so it is forgotten entirely.
    expect(store.jobs).toEqual({});
    expect(store.jobRevisions).toEqual({});
    expect(wrapper.vm.error).toBe("music-history.upload.errors.save-job");

    wrapper.unmount();
  });

  it("forgets a manual job revision along with the job when the server loses it", async () => {
    const store = useMusicHistoryStore();
    store.jobs = { "job-1": 2025 };
    store.jobRevisions = {
      "job-1": { version: "2.1.0", automatic: false },
    };
    const notFound = Object.assign(new Error("not found"), {
      response: { status: 404 },
    });
    mockFetch.mockRejectedValueOnce(notFound);

    const wrapper = mountTracker("job-1");
    wrapper.vm.startTracking();
    await flush();

    expect(store.jobs).toEqual({});
    expect(store.jobRevisions).toEqual({});

    wrapper.unmount();
  });
});
