<template>
  <main
    v-if="!isReprocessing"
    class="pb-18 mt-18 max-w-300 mx-auto w-full px-6 pt-10"
  >
    <ClientOnly>
      <HistoryUploadPending v-if="pendingJobId" :job-id="pendingJobId" />
      <template v-else-if="isWrapped">
        <Message
          v-if="importError === 'music-history.upload.errors.reprocess'"
          severity="warn"
          class="mb-6"
        >
          {{ $t("music-history.upload.errors.reprocess") }}
        </Message>
        <WrappedStats />
      </template>
    </ClientOnly>
  </main>
</template>
<script lang="ts" setup>
const { isWrapped } = storeToRefs(useWrappedStore());
const {
  availableYears,
  isLoading,
  jobs,
  jobRevisions,
  selectedYear,
  isImporting,
  importError,
} = storeToRefs(useMusicHistoryStore());
const localePath = useLocalePath();

// Only manual imports get this page's pending state: automatic background
// re-enrichment hides the statistics entirely (v-if above) and is presented
// by the global reprocess tracker instead, so no duplicate screen renders.
const pendingJobId = computed(() =>
  Object.keys(jobs.value).find(
    (jobId) =>
      jobs.value[jobId] === selectedYear.value &&
      !jobRevisions.value[jobId]?.automatic,
  ),
);

const isReprocessing = computed(() =>
  Object.keys(jobs.value).some(
    (jobId) =>
      jobs.value[jobId] === selectedYear.value &&
      jobRevisions.value[jobId]?.automatic,
  ),
);

if (import.meta.client) {
  watchEffect(() => {
    const needsUpload = !availableYears.value.length || isImporting.value;
    if (
      !isLoading.value &&
      !isWrapped.value &&
      !pendingJobId.value &&
      needsUpload
    ) {
      navigateTo(localePath("/new"));
    }
  });
}

useSeoMeta({
  title: $t("home.seo.title"),
  description: $t("home.seo.description"),
});
</script>
