import { createError, setResponseHeader, type H3Event } from "h3";
import { createSpotifyCatalog, SpotifyCatalogError } from "./catalog.service";
import { getSharedSpotifyCatalog } from "./catalog-instance";

export const toSpotifyHttpError = (
  event: H3Event,
  error: SpotifyCatalogError,
) => {
  if (error.retryAfter !== undefined) {
    setResponseHeader(event, "Retry-After", error.retryAfter);
  }
  return createError({
    statusCode: error.statusCode,
    statusMessage: error.message,
    ...(error.reason ? { data: { reason: error.reason } } : {}),
  });
};

export const useSpotifyCatalog = async <T>(
  event: H3Event,
  action: (catalog: ReturnType<typeof createSpotifyCatalog>) => Promise<T>,
): Promise<T> => {
  const catalog = getSharedSpotifyCatalog();

  try {
    return await action(catalog);
  } catch (error) {
    if (!(error instanceof SpotifyCatalogError)) {
      throw createError({
        statusCode: 503,
        statusMessage: "Spotify catalog unavailable",
      });
    }
    throw toSpotifyHttpError(event, error);
  }
};
