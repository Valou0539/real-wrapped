export default defineAppConfig({
  title: "Real Wrapped",
  // Local-only recompute version: bump when client-side statistics computation
  // changes; the archive is reprocessed locally on every boot. The name is kept
  // for compatibility with the already-persisted Pinia state.
  processVersion: "2.1.3",
  // Server enrichment version: bump when server-side enrichment changes; the
  // selected year's archive is re-submitted from IndexedDB for re-enrichment.
  serverEnrichmentVersion: "2.4.2",
});
