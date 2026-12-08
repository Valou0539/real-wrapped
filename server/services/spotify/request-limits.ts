export const SPOTIFY_QUOTA_EXCEEDED = "QUOTA_EXCEEDED";

export interface SpotifyUpstreamError {
  statusCode?: number;
  response?: {
    status?: number;
    headers?: Headers;
    _data?: { error?: { reason?: string } };
  };
  data?: { error?: { reason?: string } };
  _data?: { error?: { reason?: string } };
}

export class SpotifyCatalogError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly retryAfter?: number,
    public readonly reason?: string,
  ) {
    super(message);
  }
}

export const spotifyStatus = (
  error: SpotifyUpstreamError | null | undefined,
) => error?.response?.status ?? error?.statusCode;

const retryAfterMs = (
  header: string | null | undefined,
): number | undefined => {
  const value = header?.trim();
  if (!value) return undefined;
  const seconds = Number(value);
  if (!Number.isNaN(seconds)) {
    return Number.isFinite(seconds * 1000) && seconds >= 0
      ? seconds * 1000
      : undefined;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) =>
    setTimeout(resolve, Math.min(ms, 2_147_483_647)),
  );

const limitError = (ms: number, reason?: string) =>
  new SpotifyCatalogError(
    429,
    reason === SPOTIFY_QUOTA_EXCEEDED
      ? "Spotify feature temporarily unavailable"
      : "Spotify is rate limited",
    Math.ceil(ms / 1000),
    reason,
  );

// Quota buckets are unpublished, so group by endpoint family, never by resource ID.
export type SpotifyEndpoint =
  | "token"
  | "search"
  | "tracks"
  | "albums"
  | "artists"
  | "playlist-create"
  | "playlist-items";

export const createSpotifyRequestLimits = (spacingMs = 100) => {
  const quotas = new Map<SpotifyEndpoint, number>();
  let rateUntil = 0;
  let nextStart = 0;

  const assertQuotaAvailable = (endpoint: SpotifyEndpoint) => {
    const remaining = (quotas.get(endpoint) ?? 0) - Date.now();
    if (remaining > 0) throw limitError(remaining, SPOTIFY_QUOTA_EXCEEDED);
  };

  const run = async <T>(
    endpoint: SpotifyEndpoint,
    request: () => Promise<T>,
    retryBudget = { remaining: 3 },
  ): Promise<T> => {
    for (;;) {
      // Recheck after sleep: an in-flight response may extend the cooldown.
      for (;;) {
        assertQuotaAvailable(endpoint);
        const now = Date.now();
        const wait = Math.max(rateUntil, nextStart) - now;
        if (wait <= 0) {
          nextStart = now + spacingMs;
          break;
        }
        await sleep(wait);
      }
      try {
        return await request();
      } catch (rawError) {
        const error = rawError as SpotifyUpstreamError | undefined;
        if (spotifyStatus(error) !== 429) throw rawError;
        const reason =
          error?.data?.error?.reason ??
          error?.response?._data?.error?.reason ??
          error?._data?.error?.reason;
        const delay = retryAfterMs(
          error?.response?.headers?.get("retry-after"),
        );
        const now = Date.now();
        if (reason === SPOTIFY_QUOTA_EXCEEDED) {
          const until = Math.max(
            quotas.get(endpoint) ?? 0,
            now + (delay ?? 60_000),
          );
          quotas.set(endpoint, until);
          throw limitError(until - now, reason);
        }
        rateUntil = Math.max(rateUntil, now + (delay ?? 1000));
        if (retryBudget.remaining === 0) {
          throw limitError(rateUntil - now, reason);
        }
        retryBudget.remaining--;
      }
    }
  };

  return { run, assertQuotaAvailable };
};

let sharedLimits: ReturnType<typeof createSpotifyRequestLimits> | undefined;
export const getSharedSpotifyRequestLimits = () =>
  (sharedLimits ??= createSpotifyRequestLimits());
