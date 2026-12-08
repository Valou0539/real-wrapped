import type { EnhanceHistoryJob, JobState } from "./types";
export type { EnhanceHistoryJob };
import { createGenreLookup } from "./genres.service";
import {
  normalizeSpotifyName,
  SpotifyCatalogError,
  type createSpotifyCatalog,
} from "../spotify/catalog.service";
import type { SpotifyTrackResolution } from "../../../shared/types/spotify";
import { getSharedSpotifyCatalog } from "../spotify/catalog-instance";

export const COMPLETED_JOB_CLEANUP_DELAY = 60_000 * 10;
export const ERROR_JOB_CLEANUP_DELAY = 60_000;
export const MAX_TRACKED_JOBS = 8;
export const MAX_TRACKED_JOBS_PER_IP = 3;
export const MAX_PENDING_JOBS = 6;
export const MAX_ACTIVE_JOBS_PER_IP = 1;
export const MAX_SPOTIFY_ENRICHMENT_ITEMS = 15_000;
const MIN_SPOTIFY_TRACK_WORK = 10_000;

export class JobQueueFullError extends Error {
  constructor() {
    super("Too many history import jobs");
    this.name = "JobQueueFullError";
  }
}

const SPOTIFY_WORKERS = 4;
const MAX_CONSECUTIVE_ERRORS = 10;
const MARKET_PATTERN = /^[A-Z]{2}$/;
// Shared process-wide singleton: the catalog's 24h cache is shared across
// jobs, cover lookups and playlist creation.
const getCatalog = (): ReturnType<typeof createSpotifyCatalog> =>
  getSharedSpotifyCatalog();

const isSpotifyConfigured = (): boolean => {
  const config = useRuntimeConfig();
  return (
    !!config.spotifyClientId?.trim() &&
    !!config.spotifyClientSecret?.trim() &&
    MARKET_PATTERN.test((config.spotifyMarket ?? "").trim().toUpperCase())
  );
};

const getJobsMap = (): Map<string, EnhanceHistoryJob> => {
  if (!globalThis.__enhanceHistoryJobs) {
    globalThis.__enhanceHistoryJobs = new Map();
  }
  return globalThis.__enhanceHistoryJobs;
};

const isActiveJob = (job: EnhanceHistoryJob): boolean =>
  job.status === "pending" || job.status === "processing";

const assertJobCapacity = (
  jobs: Map<string, EnhanceHistoryJob>,
  ownerKey: string,
): void => {
  let pendingCount = 0;
  let trackedOwnerCount = 0;
  let activeOwnerCount = 0;

  for (const job of jobs.values()) {
    if (job.status === "pending") pendingCount++;
    if ((job.ownerKey ?? "unknown") === ownerKey) {
      trackedOwnerCount++;
      if (isActiveJob(job)) activeOwnerCount++;
    }
  }

  if (
    jobs.size >= MAX_TRACKED_JOBS ||
    trackedOwnerCount >= MAX_TRACKED_JOBS_PER_IP ||
    pendingCount >= MAX_PENDING_JOBS ||
    activeOwnerCount >= MAX_ACTIVE_JOBS_PER_IP
  ) {
    throw new JobQueueFullError();
  }
};

const scheduleJobCleanup = (jobId: string, delay: number): void => {
  const timer = setTimeout(() => {
    deleteJob(jobId);
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
};

export const assertJobCreationCapacity = (ownerKey: string): void => {
  assertJobCapacity(getJobsMap(), ownerKey);
};

export const createJob = (
  tracks: MusicHistoryTrack[],
  ownerKey = "unknown",
): string => {
  const jobId = crypto.randomUUID();
  const jobs = getJobsMap();
  assertJobCreationCapacity(ownerKey);

  jobs.set(jobId, {
    tracks,
    progress: 0,
    status: "pending",
    result: null,
    createdAt: Date.now(),
    ownerKey,
  });

  return jobId;
};

export const getJob = (jobId: string): EnhanceHistoryJob | undefined => {
  return getJobsMap().get(jobId);
};

const getQueuePosition = (jobId: string): number | null => {
  const jobs = getJobsMap();
  const pendingJobs: { jobId: string; createdAt: number }[] = [];

  for (const [id, job] of jobs.entries()) {
    if (job.status === "pending") {
      pendingJobs.push({ jobId: id, createdAt: job.createdAt });
    }
  }

  // Trier par date de création (plus ancien en premier)
  pendingJobs.sort((a, b) => a.createdAt - b.createdAt);

  const position = pendingJobs.findIndex((j) => j.jobId === jobId);
  if (position === -1) {
    return null;
  }

  // Retourne le nombre de personnes devant (position 0 = 0 personnes devant)
  return position + 1;
};

export const getJobState = (jobId: string): JobState | null => {
  const job = getJob(jobId);

  if (!job) {
    return null;
  }

  const state: JobState = {
    jobId,
    status: job.status,
    progress: job.progress,
    result: job.result,
    error: job.error,
    ...(job.enrichmentPartial ? { enrichmentPartial: true } : {}),
    ...(job.spotifyLimited ? { spotifyLimited: true } : {}),
  };

  // Ajouter la position dans la queue si le job est en attente
  if (job.status === "pending") {
    const position = getQueuePosition(jobId);
    if (position !== null) {
      state.queuePosition = position;
    }
  }

  return state;
};

export const deleteJob = (jobId: string): void => {
  getJobsMap().delete(jobId);
};

/**
 * Cancels a pending or processing job. Pending jobs simply disappear; a
 * processing job is flagged so its workers stop pulling new work, and is
 * untracked immediately — the handful of in-flight Spotify lookups finish in
 * the background but their result is never stored anywhere.
 */
export const cancelJob = (jobId: string): boolean => {
  const job = getJob(jobId);
  if (!job || (job.status !== "pending" && job.status !== "processing")) {
    return false;
  }
  job.cancelled = true;
  deleteJob(jobId);
  return true;
};

export const isJobRunning = (): boolean => {
  const jobs = getJobsMap();
  for (const job of jobs.values()) {
    if (job.status === "processing") {
      return true;
    }
  }
  return false;
};

const getNextPendingJob = (): {
  jobId: string;
  job: EnhanceHistoryJob;
} | null => {
  const jobs = getJobsMap();
  let oldest: { jobId: string; job: EnhanceHistoryJob } | null = null;

  for (const [jobId, job] of jobs.entries()) {
    if (job.status === "pending") {
      if (!oldest || job.createdAt < oldest.job.createdAt) {
        oldest = { jobId, job };
      }
    }
  }

  return oldest;
};

const processNextJob = (): void => {
  if (isJobRunning()) {
    return;
  }

  const next = getNextPendingJob();
  if (next) {
    startProcessing(next.jobId);
  }
};

interface TrackWork {
  key: string;
  artistName: string;
  trackName: string;
  spotifyTrackId?: string;
  totalMsPlayed: number;
}

const trackWorkKey = (track: MusicHistoryTrack): string =>
  track.spotifyTrackId
    ? `id:${track.spotifyTrackId}`
    : JSON.stringify([track.artistName, track.trackName]);

type GenreWork =
  | { key: string; artistId: string }
  | { key: string; artistName: string };

const artistIdForRow = (
  track: SpotifyTrackResolution | undefined,
  normalizedName: string,
): string | undefined => {
  let artistId: string | undefined;
  for (const credit of track?.artistCredits ?? []) {
    if (normalizeSpotifyName(credit.name) !== normalizedName) continue;
    if (artistId && artistId !== credit.id) return undefined;
    artistId = credit.id;
  }
  return artistId;
};

interface EnrichmentResults {
  genres: Map<string, string[]>;
  genreKeys: Map<number, string>;
  trackResolutions: Map<string, SpotifyTrackResolution>;
  stoppedEarly: boolean;
  spotifyLimited: boolean;
}

/**
 * Resolves track metadata first so genre work can use credited Spotify IDs.
 * All stages share the same worker and circuit-breaker logic.
 */
const fetchSpotifyEnrichment = async (
  tracks: MusicHistoryTrack[],
  lookupResults: (string[] | undefined)[],
  allowedArtists: Set<string>,
  trackWork: TrackWork[],
  onProgress: (progress: number) => void,
  shouldStop: () => boolean = () => false,
): Promise<EnrichmentResults> => {
  const genres = new Map<string, string[]>();
  const genreKeys = new Map<number, string>();
  const trackResolutions = new Map<string, SpotifyTrackResolution>();
  let consecutiveErrors = 0;
  let loggedErrors = 0;
  let stopped = false;
  let spotifyLimited = false;

  const runWorkers = async <T>(
    work: T[],
    lookup: (item: T) => Promise<void>,
    reportDone: (done: number) => void,
  ): Promise<void> => {
    let index = 0;
    let done = 0;
    const worker = async (): Promise<void> => {
      while (!stopped && !shouldStop() && index < work.length) {
        try {
          await lookup(work[index++]!);
          // A null result means "no match", not a failure.
          consecutiveErrors = 0;
        } catch (error) {
          if (error instanceof SpotifyCatalogError && error.statusCode === 429) {
            spotifyLimited = true;
          } else {
            consecutiveErrors++;
            // Keep failures diagnosable without logging every lookup.
            if (loggedErrors < 3) {
              loggedErrors++;
              const status = (error as { statusCode?: number })?.statusCode;
              console.warn(
                `Spotify enrichment lookup failed${status ? ` (${status})` : ""}:`,
                (error as Error)?.message ?? error,
              );
            }
            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS && !stopped) {
              stopped = true;
              console.warn(
                `Spotify enrichment stopped after ${MAX_CONSECUTIVE_ERRORS} consecutive errors; remaining artists and tracks will have no Spotify enrichment.`,
              );
            }
          }
        }
        reportDone(++done);
      }
    };
    const workerCount = Math.min(SPOTIFY_WORKERS, work.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  };

  const trackStageEnd = allowedArtists.size ? 70 : 100;
  await runWorkers(
    trackWork,
    async (item) => {
      // An export-provided ID is authoritative; do not search for a substitute.
      const result = item.spotifyTrackId
        ? await getCatalog().findTrackById(item.spotifyTrackId, {
            patient: true,
            artistName: item.artistName,
            trackName: item.trackName,
          })
        : await getCatalog().findTrack(item.artistName, item.trackName, {
            patient: true,
          });
      if (result) trackResolutions.set(item.key, result);
    },
    (done) => onProgress(Math.floor((done / trackWork.length) * trackStageEnd)),
  );

  if (allowedArtists.size && !stopped && !shouldStop()) {
    const direct = new Map<string, GenreWork>();
    const fallback = new Map<string, GenreWork>();
    tracks.forEach((track, index) => {
      if (
        lookupResults[index] !== undefined ||
        !allowedArtists.has(track.artistName)
      ) {
        return;
      }
      const name = normalizeSpotifyName(track.artistName);
      const artistId = artistIdForRow(
        trackResolutions.get(trackWorkKey(track)),
        name,
      );
      if (artistId) {
        const key = `id:${artistId}`;
        genreKeys.set(index, key);
        if (!direct.has(key)) direct.set(key, { key, artistId });
      } else {
        const key = `name:${name}`;
        genreKeys.set(index, key);
        if (!fallback.has(key)) {
          fallback.set(key, { key, artistName: track.artistName });
        }
      }
    });

    // Homonyms can produce multiple IDs per allowed name. The cap is on work
    // units, not rows, and direct matches get the remaining budget first.
    const budget = MAX_SPOTIFY_ENRICHMENT_ITEMS - trackWork.length;
    const directWork = [...direct.values()].slice(0, budget);
    const fallbackWork = [...fallback.values()].slice(
      0,
      budget - directWork.length,
    );
    const total = directWork.length + fallbackWork.length;
    const fetchGenres = async (item: GenreWork) => {
      const result =
        "artistId" in item
          ? await getCatalog().findArtistGenresById(item.artistId, {
              patient: true,
            })
          : await getCatalog().findArtistGenres(item.artistName, {
              patient: true,
            });
      if (result) genres.set(item.key, result.genres);
    };
    const reportGenres = (done: number) =>
      onProgress(
        trackStageEnd + Math.floor((done / total) * (100 - trackStageEnd)),
      );
    await runWorkers(directWork, fetchGenres, reportGenres);
    await runWorkers(fallbackWork, fetchGenres, (done) =>
      reportGenres(directWork.length + done),
    );
  }
  return {
    genres,
    genreKeys,
    trackResolutions,
    stoppedEarly: stopped,
    spotifyLimited,
  };
};

export const startProcessing = async (jobId: string): Promise<void> => {
  const job = getJob(jobId);

  if (!job || job.status !== "pending") {
    return;
  }

  job.status = "processing";

  try {
    const lookupGenres = createGenreLookup(useRuntimeConfig().historyGenres);

    // Histories can hold tens of thousands of rows: memoize the lookup per
    // unique artist/track pair. Nested maps avoid key-collision concerns.
    const lookupCache = new Map<string, Map<string, string[] | undefined>>();
    const cachedLookup = (track: MusicHistoryTrack): string[] | undefined => {
      let perArtist = lookupCache.get(track.artistName);
      if (!perArtist) {
        perArtist = new Map();
        lookupCache.set(track.artistName, perArtist);
      }
      if (perArtist.has(track.trackName)) {
        return perArtist.get(track.trackName);
      }
      const result = lookupGenres(track);
      perArtist.set(track.trackName, result);
      return result;
    };

    const lookupResults = job.tracks.map(cachedLookup);

    // Artists not covered by the admin catalog (first-appearance order).
    const artistsToFetch: string[] = [];
    const seenArtists = new Set<string>();
    job.tracks.forEach((track, index) => {
      if (lookupResults[index] !== undefined) return;
      if (seenArtists.has(track.artistName)) return;
      seenArtists.add(track.artistName);
      artistsToFetch.push(track.artistName);
    });

    // Every unique track is a candidate for album metadata resolution.
    // Export-provided Spotify ids key by id (authoritative, no fuzzy search);
    // other rows key by artist+title. Tracks are prioritized by descending
    // total listening time so the most-played titles get covered first.
    const trackWorkByKey = new Map<string, TrackWork>();
    for (const track of job.tracks) {
      const key = trackWorkKey(track);
      const existing = trackWorkByKey.get(key);
      if (existing) {
        existing.totalMsPlayed += track.msPlayed;
        continue;
      }
      trackWorkByKey.set(key, {
        key,
        artistName: track.artistName,
        trackName: track.trackName,
        ...(track.spotifyTrackId
          ? { spotifyTrackId: track.spotifyTrackId }
          : {}),
        totalMsPlayed: track.msPlayed,
      });
    }
    const orderedTrackWork = [...trackWorkByKey.values()].sort(
      (a, b) => b.totalMsPlayed - a.totalMsPlayed,
    );

    let enrichment: EnrichmentResults | undefined;
    // Reserve room for track metadata on large histories without raising the job cap.
    const reservedTrackWork = Math.min(
      orderedTrackWork.length,
      MIN_SPOTIFY_TRACK_WORK,
    );
    const limitedArtistsToFetch = artistsToFetch.slice(
      0,
      MAX_SPOTIFY_ENRICHMENT_ITEMS - reservedTrackWork,
    );
    const limitedTrackWork = orderedTrackWork.slice(
      0,
      MAX_SPOTIFY_ENRICHMENT_ITEMS - limitedArtistsToFetch.length,
    );
    const totalWork = limitedArtistsToFetch.length + limitedTrackWork.length;
    if (totalWork > 0 && isSpotifyConfigured()) {
      enrichment = await fetchSpotifyEnrichment(
        job.tracks,
        lookupResults,
        new Set(limitedArtistsToFetch),
        limitedTrackWork,
        (progress) => {
          job.progress = progress;
        },
        () => !!job.cancelled,
      );
      if (enrichment.stoppedEarly || enrichment.spotifyLimited) {
        job.enrichmentPartial = true;
      }
      if (enrichment.spotifyLimited) job.spotifyLimited = true;
    }

    if (job.cancelled) return;

    job.result = job.tracks.map((track, index) => {
      const resolution = enrichment?.trackResolutions.get(trackWorkKey(track));
      const genreKey = enrichment?.genreKeys.get(index);
      const albumName = track.albumName ?? resolution?.albumName;
      // An export-provided album name is authoritative: never attach a
      // Spotify album id that belongs to a different album title.
      const spotifyAlbumId =
        !track.albumName ||
        (resolution?.albumName &&
          normalizeSpotifyName(track.albumName) ===
            normalizeSpotifyName(resolution.albumName))
          ? resolution?.spotifyAlbumId
          : undefined;
      const spotifyTrackId = track.spotifyTrackId ?? resolution?.id;
      return {
        ...track,
        genres:
          lookupResults[index] ??
          (genreKey ? enrichment?.genres.get(genreKey) : undefined) ??
          [],
        ...(albumName ? { albumName } : {}),
        ...(spotifyAlbumId ? { spotifyAlbumId } : {}),
        ...(resolution?.artists.length ? { artists: resolution.artists } : {}),
        ...(spotifyTrackId ? { spotifyTrackId } : {}),
      };
    });
    job.progress = 100;
    job.status = "completed";
    job.tracks = [];
    scheduleJobCleanup(jobId, COMPLETED_JOB_CLEANUP_DELAY);
  } catch (error) {
    job.status = "error";
    job.error = error instanceof Error ? error.message : "Unknown error";
    job.tracks = [];
    scheduleJobCleanup(jobId, ERROR_JOB_CLEANUP_DELAY);
    console.error(`Job ${jobId} failed:`, error);
  } finally {
    // Process next pending job in queue
    processNextJob();
  }
};
