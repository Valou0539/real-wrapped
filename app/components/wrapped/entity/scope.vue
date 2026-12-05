<template>
  <div
    class="text-wrapped-fg/80 text-[15px] font-bold uppercase tracking-[0.12em]"
  >
    {{
      $t("music-history.entity.scope", {
        year: selectedYear ?? "",
        period: periodLabel,
      })
    }}
  </div>
</template>

<script lang="ts" setup>
const month = useWrappedMonth();
const musicHistoryStore = useMusicHistoryStore();
const { selectedYear } = storeToRefs(musicHistoryStore);

const periodKeys = [
  "primevue.monthShortJanuary",
  "primevue.monthShortFebruary",
  "primevue.monthShortMarch",
  "primevue.monthShortApril",
  "primevue.monthShortMay",
  "primevue.monthShortJune",
  "primevue.monthShortJuly",
  "primevue.monthShortAugust",
  "primevue.monthShortSeptember",
  "primevue.monthShortOctober",
  "primevue.monthShortNovember",
  "primevue.monthShortDecember",
];

const periodLabel = computed(() =>
  month.value === "all"
    ? $t("music-history.stats.all")
    : $t(periodKeys[month.value] ?? ""),
);
</script>
