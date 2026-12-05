import { useSpotifyCatalog } from "../../services/spotify/catalog-http";

const ALBUM_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");

  const { id } = getQuery(event);
  if (typeof id !== "string" || !ALBUM_ID_PATTERN.test(id)) {
    throw createError({
      statusCode: 400,
      statusMessage: "A valid Spotify album id is required",
    });
  }

  return {
    cover: await useSpotifyCatalog(event, (catalog) =>
      catalog.findAlbumCoverById(id),
    ),
  };
});
