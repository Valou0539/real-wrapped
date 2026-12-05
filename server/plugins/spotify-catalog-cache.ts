import { flushSharedSpotifyCatalog } from "../services/spotify/catalog-instance";

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("close", flushSharedSpotifyCatalog);
});
