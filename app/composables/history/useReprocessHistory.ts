// Module-level in-flight guard: the boot hook and the year/jobs watcher can
// fire reprocess concurrently, and both would pass the store guards before
// either request lands its job in the store.
const submittingYears = new Set<number>();

/**
 * Re-enriches the currently selected archived year when the server enrichment
 * version moved on. Only the selected year is resubmitted — the archive never
 * leaves the device except for this enrichment round-trip — and only the
 * minimal import fields are sent, conservatively keeping the album/track
 * identity the archive already carries. Enrichments serialize: the server
 * allows one active job per client, so a stale year waits for the running job
 * to clear before being submitted.
 */
export const useReprocessHistory = () => {
  // Captured during setup: the request must stay usable in the async callback
  // fired after the app is mounted.
  const request = useEnhanceHistoryRequest();
  const appConfig = useAppConfig();
  const store = useMusicHistoryStore();

  const reprocess = async () => {
    const version = appConfig.serverEnrichmentVersion;
    const year = store.selectedYear;
    const tracks = store.history;

    if (
      year === undefined ||
      !tracks?.length ||
      store.enrichmentVersions[year] === version ||
      store.enrichmentAttempts[year] ||
      submittingYears.has(year) ||
      Object.keys(store.jobs).length > 0 ||
      store.isImporting ||
      store.isLoading
    ) {
      return;
    }

    // Recorded before the request lands: even a failed submission must not
    // be retried by the jobs watcher in a tight loop — the next boot is the
    // retry.
    store.enrichmentAttempts[year] = true;
    submittingYears.add(year);
    store.isLoading = true;
    try {
      const data = await request.execute(
        tracks.map(
          ({
            endTime,
            artistName,
            trackName,
            msPlayed,
            albumName,
            spotifyTrackId,
          }) => {
            // A single-like album identity (release titled like the track)
            // must not survive re-enrichment: the server treats the archived
            // album name and id as authoritative, so keeping them would pin
            // the row to the single forever. Dropping both forces a fresh
            // search, whose picker now prefers the album release. Genuine
            // albums keep their identity and stay cheap id lookups.
            const singleLike =
              !!albumName && isSingleLikeRelease(trackName, albumName);
            return {
              endTime,
              artistName,
              trackName,
              msPlayed,
              ...(albumName && !singleLike ? { albumName } : {}),
              ...(spotifyTrackId && !singleLike ? { spotifyTrackId } : {}),
            };
          },
        ),
      );

      // The stamp is tied to the submission: a job interrupted before
      // completion leaves the year stale so the next boot can retry.
      store.jobs[data.jobId] = year;
      store.jobRevisions[data.jobId] = { version, automatic: true };
    } catch (error) {
      console.error("Failed to start history re-enrichment:", error);
      store.importError = "music-history.upload.errors.reprocess";
    } finally {
      submittingYears.delete(year);
      store.isLoading = false;
    }
  };

  return { reprocess };
};
