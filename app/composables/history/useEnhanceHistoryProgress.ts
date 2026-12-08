import { useToast } from "primevue/usetoast";

interface JobState {
  jobId: string;
  status: "pending" | "processing" | "completed" | "error";
  progress: number;
  result: EnhancedMusicHistoryTrack[] | null;
  error?: string;
  queuePosition?: number;
  enrichmentPartial?: boolean;
  spotifyLimited?: boolean;
}

interface TrackingSession {
  jobId: string;
  jobYear: number;
  checking: boolean;
}

const POLLING_INTERVAL = 10000;

/**
 * Composable pour suivre la progression de l'enrichissement de l'historique musical via polling
 */
export const useEnhanceHistoryProgress = (jobId: string) => {
  const progress = ref(0);
  const queuePosition = ref<number | undefined>();
  const musicHistoryStore = useMusicHistoryStore();
  const error = ref<string | undefined>();
  // Captured during setup so they stay usable inside async polling callbacks.
  const { processHistory } = useMusicHistoryProcessor();
  const localePath = useLocalePath();
  const toast = useToast();
  const { t } = useI18n();

  let tracking: TrackingSession | null = null;
  let pollingInterval: ReturnType<typeof setInterval> | null = null;

  /**
   * Récupère l'état du job
   */
  const fetchJobState = async (
    id: string,
  ): Promise<JobState | null | "missing"> => {
    try {
      return await $fetch<JobState>(`/api/enhance-history?jobId=${id}`);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response
        ?.status;
      if (status === 404) return "missing";
      console.error("Polling error:", err);
      return null;
    }
  };

  /**
   * Démarre le polling pour suivre la progression
   */
  const startTracking = () => {
    const jobYear = musicHistoryStore.jobs[jobId];

    if (jobYear === undefined) {
      error.value = "music-history.upload.errors.missing-job";
      console.error("No pending job found in store");
      return;
    }

    invalidateTracking();
    error.value = undefined;

    // The revision ties the completion to the enrichment version the job was
    // submitted with, and whether it was queued automatically in background.
    const revision = musicHistoryStore.jobRevisions[jobId];

    const session: TrackingSession = { jobId, jobYear, checking: false };
    tracking = session;

    const isCurrent = () =>
      tracking === session && musicHistoryStore.jobs[jobId] === jobYear;

    const runCheck = async () => {
      if (!isCurrent() || session.checking) return;
      session.checking = true;

      try {
        const state = await fetchJobState(jobId);
        if (!isCurrent()) return;

        if (state === "missing") {
          // The job no longer exists server-side (server restart or
          // cancellation): retrying is pointless, forget it entirely.
          error.value = "music-history.upload.errors.fetch-job";
          stopTracking();
          return;
        }

        if (!state) {
          // A background re-enrichment is best-effort and invisible: a
          // transient network failure must not kill it, polling continues.
          if (revision?.automatic) return;
          error.value = "music-history.upload.errors.fetch-job";
          stopPolling();
          return;
        }

        progress.value = state.progress;
        queuePosition.value = state.queuePosition;

        if (state.status === "error") {
          error.value = "music-history.upload.errors.job-failed";
          stopTracking();
          return;
        }

        if (state.status === "completed" && state.result) {
          stopPolling();

          // A partial enrichment (Spotify circuit breaker hit, typically on
          // exhausted quota) is still saved — partial data beats none — but
          // the year keeps its stale version stamp so the next boot retries.
          // Successful resolutions sit in the server cache, so each retry
          // converges instead of restarting from zero.
          if (revision && !state.enrichmentPartial) {
            await musicHistoryStore.saveYearHistory(jobYear, state.result, {
              enrichmentVersion: revision.version,
              activate: !revision.automatic,
            });
          } else {
            await musicHistoryStore.saveYearHistory(jobYear, state.result, {
              activate: revision ? !revision.automatic : undefined,
            });
          }
          if (!isCurrent()) return;

          // An automatic job refreshes the statistics only when its year is
          // the one on screen; it never interrupts the user with a slideshow.
          const recalculate = revision?.automatic
            ? musicHistoryStore.selectedYear === jobYear
            : true;
          if (recalculate && musicHistoryStore.history) {
            processHistory(musicHistoryStore.history);
          }

          if (!revision?.automatic) {
            musicHistoryStore.isImporting = false;
            if (state.spotifyLimited) {
              toast.add({
                severity: "warn",
                summary: t("music-history.spotify.enrichment-partial"),
                life: 8000,
              });
            }
          }
          stopTracking();

          if (!revision?.automatic) {
            navigateTo(localePath("/slideshow"));
          }
        }
      } catch (err) {
        if (!isCurrent()) return;

        console.error("Failed to complete history import:", err);
        error.value = "music-history.upload.errors.save-job";
        // The completed job is consumed server-side: when a background save
        // cannot commit, keeping the pending entry would block the requeue on
        // next boot. Forgetting it leaves the year stale, so it retries.
        if (revision?.automatic) {
          stopTracking();
        } else {
          stopPolling();
        }
      } finally {
        session.checking = false;
      }
    };

    runCheck();
    pollingInterval = setInterval(runCheck, POLLING_INTERVAL);
  };

  /**
   * Arrête le polling sans effacer le job
   */
  const stopPolling = () => {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  };

  const invalidateTracking = () => {
    tracking = null;
    stopPolling();
  };

  /**
   * Arrête le polling et efface le job (job terminé ou annulé)
   */
  const stopTracking = () => {
    invalidateTracking();
    musicHistoryStore.forgetJob(jobId);
  };

  /**
   * Annule le job en cours (uniquement si en attente)
   */
  const cancelJob = async (): Promise<boolean> => {
    if (musicHistoryStore.jobs[jobId] === undefined) {
      return false;
    }

    try {
      await useCancelJobRequest().execute(jobId);
      stopTracking();
      return true;
    } catch (err) {
      console.error("Failed to cancel job:", err);
      return false;
    }
  };

  // Cleanup automatique au démontage (arrête le polling mais garde le job)
  onBeforeUnmount(() => {
    invalidateTracking();
  });

  return {
    progress: readonly(progress),
    queuePosition: readonly(queuePosition),
    error: readonly(error),
    startTracking,
    stopTracking,
    cancelJob,
  };
};
