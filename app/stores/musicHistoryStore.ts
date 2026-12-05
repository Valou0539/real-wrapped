import { indexedDbStorage } from "@/utils/indexedDbStorage";

type HistoryArchive = Record<string, EnhancedMusicHistoryTrack[]>;
type EnrichmentVersions = Record<string, string>;
type JobRevision = { version: string; automatic: boolean };

const ARCHIVE_KEY = "music-history-years";
const VERSIONS_KEY = "music-history-enrichment-versions";
const LEGACY_KEY = "music-history";

const sanitizeArchive = (value: unknown): HistoryArchive => {
  if (!value || typeof value !== "object") return {};

  return Object.fromEntries(
    Object.entries(value).filter(
      ([year, tracks]) =>
        isHistoryYear(Number(year)) &&
        Array.isArray(tracks) &&
        tracks.length > 0,
    ),
  );
};

const sanitizeVersions = (value: unknown): EnrichmentVersions => {
  if (!value || typeof value !== "object") return {};

  return Object.fromEntries(
    Object.entries(value).filter(
      ([year, version]) =>
        isHistoryYear(Number(year)) && typeof version === "string",
    ),
  );
};

export const useMusicHistoryStore = defineStore(
  "music-history",
  () => {
    const histories = shallowRef<HistoryArchive>({});
    const history = shallowRef<EnhancedMusicHistoryTrack[] | undefined>(
      undefined,
    );
    const jobs = ref<Record<string, number>>({});
    const jobRevisions = ref<Record<string, JobRevision>>({});
    const enrichmentVersions = shallowRef<EnrichmentVersions>({});
    const selectedYear = ref<number | undefined>(undefined);
    // Years already submitted for automatic re-enrichment in this session.
    // Deliberately NOT persisted: a partial enrichment retries on the next
    // boot, but never loops inside a running session (a retry immediately
    // after a quota-exhausted failure would burn the same empty quota).
    const enrichmentAttempts = ref<Record<number, true>>({});
    const isImporting = ref(false);
    const isLoading = ref(false);
    const importError = ref<string | undefined>(undefined);

    let loadPromise: Promise<void> | null = null;

    // Archive writes are serialized through this tail: concurrent saves and
    // deletes would otherwise read a stale archive snapshot and silently drop
    // the other operation's year.
    let archiveWrite: Promise<void> = Promise.resolve();
    const enqueueArchiveWrite = (write: () => Promise<void>) => {
      const next = archiveWrite.then(write);
      archiveWrite = next.catch(() => {});
      return next;
    };

    const availableYears = computed(() =>
      [
        ...Object.keys(histories.value).map(Number),
        ...Object.values(jobs.value),
      ]
        .filter((year, index, all) => all.indexOf(year) === index)
        .sort((a, b) => b - a),
    );

    const activateYear = (year: number | undefined) => {
      selectedYear.value = year;
      history.value = year === undefined ? undefined : histories.value[year];
    };

    const readArchive = async (): Promise<HistoryArchive> => {
      const stored =
        await indexedDbStorage.getItem<HistoryArchive>(ARCHIVE_KEY);
      if (stored) return sanitizeArchive(stored);

      const legacy =
        await indexedDbStorage.getItem<EnhancedMusicHistoryTrack[]>(LEGACY_KEY);
      if (!Array.isArray(legacy)) return {};

      const migrated = sanitizeArchive(partitionHistoryByYear(legacy));
      if (Object.keys(migrated).length > 0) {
        await indexedDbStorage.setItem(ARCHIVE_KEY, toRaw(migrated));
      }
      return migrated;
    };

    const loadHistory = () => {
      loadPromise ??= (async () => {
        isLoading.value = true;
        try {
          histories.value = await readArchive();
          enrichmentVersions.value = sanitizeVersions(
            await indexedDbStorage.getItem<EnrichmentVersions>(VERSIONS_KEY),
          );

          const years = availableYears.value;
          activateYear(
            selectedYear.value !== undefined &&
              years.includes(selectedYear.value)
              ? selectedYear.value
              : years[0],
          );
        } catch (error) {
          loadPromise = null;
          importError.value = "music-history.upload.errors.load-history";
          throw error;
        } finally {
          isLoading.value = false;
        }
      })();

      return loadPromise;
    };

    const saveYearHistory = async (
      year: number,
      tracks: EnhancedMusicHistoryTrack[],
      options?: { enrichmentVersion?: string; activate?: boolean },
    ) => {
      await loadHistory();

      if (!isHistoryYear(year)) {
        throw new Error(`Invalid history year: ${year}`);
      }

      const yearTracks = filterHistoryByYear(tracks, year);
      if (yearTracks.length === 0) {
        throw new Error(`No history tracks for year ${year}`);
      }

      await enqueueArchiveWrite(async () => {
        const nextArchive = { ...histories.value, [year]: yearTracks };
        const entries: Record<string, unknown> = {
          [ARCHIVE_KEY]: toRaw(nextArchive),
        };
        let nextVersions: EnrichmentVersions | undefined;
        if (options?.enrichmentVersion) {
          nextVersions = {
            ...enrichmentVersions.value,
            [year]: options.enrichmentVersion,
          };
          entries[VERSIONS_KEY] = nextVersions;
        }

        // Only versioned writes need the atomic multi-entry transaction;
        // plain archive writes keep the historical single-entry shape.
        if (nextVersions) {
          await indexedDbStorage.setItems(entries);
        } else {
          await indexedDbStorage.setItem(ARCHIVE_KEY, entries[ARCHIVE_KEY]);
        }

        // In-memory state only catches up once the disk commit succeeded.
        histories.value = nextArchive;
        if (nextVersions) enrichmentVersions.value = nextVersions;
      });

      // A background (automatic) save must never hijack the year selection —
      // unless the year is already the selected one, in which case the
      // refreshed tracks have to be swapped in.
      if (options?.activate !== false || selectedYear.value === year) {
        activateYear(year);
      }
    };

    const saveHistory = async () => {
      if (!history.value) return;

      const [firstYear] = Object.keys(partitionHistoryByYear(history.value))
        .map(Number)
        .sort((a, b) => b - a);
      const year = selectedYear.value ?? firstYear;
      if (year === undefined) return;

      await saveYearHistory(year, history.value);
    };

    const selectYear = (year: number) => {
      if (!availableYears.value.includes(year)) return false;

      activateYear(year);
      return true;
    };

    const readYearHistory = async (
      year: number,
    ): Promise<EnhancedMusicHistoryTrack[] | undefined> => {
      if (!isHistoryYear(year)) return undefined;

      const tracks = (await readArchive())[year];
      return tracks ? [...tracks] : undefined;
    };

    const deleteHistory = async () => {
      await loadHistory();

      const year = selectedYear.value;
      await enqueueArchiveWrite(async () => {
        if (year === undefined || !histories.value[year]) return;

        const remaining = { ...histories.value };
        delete remaining[year];
        const entries: Record<string, unknown> = {
          [ARCHIVE_KEY]: toRaw(remaining),
        };
        let nextVersions: EnrichmentVersions | undefined;
        if (enrichmentVersions.value[year]) {
          nextVersions = { ...enrichmentVersions.value };
          delete nextVersions[year];
          entries[VERSIONS_KEY] = nextVersions;
        }

        if (nextVersions) {
          await indexedDbStorage.setItems(entries);
        } else {
          await indexedDbStorage.setItem(ARCHIVE_KEY, entries[ARCHIVE_KEY]);
        }
        histories.value = remaining;
        if (nextVersions) enrichmentVersions.value = nextVersions;
      });

      activateYear(availableYears.value[0]);
      jobs.value = {};
      jobRevisions.value = {};
    };

    const forgetJob = (id: string) => {
      delete jobs.value[id];
      delete jobRevisions.value[id];
    };

    return {
      histories,
      history,
      jobs,
      jobRevisions,
      enrichmentVersions,
      enrichmentAttempts,
      selectedYear,
      isImporting,
      isLoading,
      importError,
      availableYears,
      loadHistory,
      saveHistory,
      saveYearHistory,
      selectYear,
      readYearHistory,
      deleteHistory,
      forgetJob,
    };
  },
  {
    persist: {
      pick: ["jobs", "jobRevisions", "selectedYear"],
      storage: piniaPluginPersistedstate.localStorage(),
    },
  },
);
