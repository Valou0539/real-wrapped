<template>
  <main
    v-if="showPending"
    class="pb-18 mt-18 max-w-300 mx-auto w-full px-6 pt-10"
  >
    <HistoryUploadPending :job-id="jobId" :tracker="tracker" />
  </main>
</template>

<script lang="ts" setup>
const props = defineProps<{ jobId: string }>();

const musicHistoryStore = useMusicHistoryStore();
const route = useRoute();
const localePath = useLocalePath();

// This component owns the polling for automatic re-enrichment jobs: it stays
// mounted across route changes even when the home pending UI unmounts.
const tracker = useEnhanceHistoryProgress(props.jobId);

// The pending screen replaces the home statistics while the selected year is
// being updated; anywhere else the job stays invisible in the background.
const showPending = computed(
  () =>
    route.path.replace(/\/$/, "") === localePath("/").replace(/\/$/, "") &&
    musicHistoryStore.jobs[props.jobId] === musicHistoryStore.selectedYear,
);

onMounted(tracker.startTracking);

watch(tracker.error, (value) => {
  if (value) {
    musicHistoryStore.importError = "music-history.upload.errors.reprocess";
  }
});
</script>
