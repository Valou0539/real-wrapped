export default defineNuxtPlugin(async (nuxtApp) => {
  const musicHistoryStore = useMusicHistoryStore();
  const { processHistory } = useMusicHistoryProcessor();
  // Captured before any await so the request stays valid in the app:mounted
  // callback.
  const { reprocess } = useReprocessHistory();

  // Load history from IndexedDB if not already loaded
  try {
    await musicHistoryStore.loadHistory();
  } catch (error) {
    console.error("Failed to load music history", error);
  }

  // Local statistics are recomputed on every boot, independently of the
  // server enrichment version.
  if (musicHistoryStore.history) {
    processHistory(musicHistoryStore.history);
  }

  // Once the app is mounted, resubmit the selected archived year when the
  // server enrichment version moved on since its last enrichment.
  nuxtApp.hooks.hook("app:mounted", () => {
    void reprocess();
  });

  // Same check when the user switches year without reloading, and when a
  // running job clears: enrichments serialize server-side, so a stale year
  // becomes submittable exactly when the previous job is forgotten. The
  // reprocess guards make every extra trigger a no-op.
  watch(
    [() => musicHistoryStore.selectedYear, () => musicHistoryStore.jobs],
    () => {
      void reprocess();
    },
    { deep: true },
  );
});
