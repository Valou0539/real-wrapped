export type JobStatus = "pending" | "processing" | "completed" | "error";

export interface EnhanceHistoryJob {
  tracks: MusicHistoryTrack[];
  progress: number;
  status: JobStatus;
  result: EnhancedMusicHistoryTrack[] | null;
  error?: string;
  createdAt: number;
  ownerKey: string;
  cancelled?: boolean;
  // Set when Spotify enrichment is incomplete: the result is usable but the
  // year must not be stamped with the enrichment version so a later boot
  // retries once quota resets.
  enrichmentPartial?: boolean;
  spotifyLimited?: boolean;
}

export interface JobState {
  jobId: string;
  status: JobStatus;
  progress: number;
  result: EnhancedMusicHistoryTrack[] | null;
  error?: string;
  queuePosition?: number;
  enrichmentPartial?: boolean;
  spotifyLimited?: boolean;
}
