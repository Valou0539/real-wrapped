<template>
  <template v-if="top.length">
    <WrappedStatsAlbumsGlobal
      :play-time="playTime"
      :play-count="playCount"
      :albums-count="albumsCount"
    />
    <WrappedStatsAlbumsTop :top="top" :month="month" />
  </template>
  <p v-else class="text-wrapped-fg/70 py-10 text-center text-sm">
    {{ $t("music-history.stats.albums-legacy") }}
  </p>
</template>

<script lang="ts" setup>
const props = defineProps<{
  month: number | "all";
  playTime: number;
  playCount: number;
}>();

const { topAlbums, monthlyTopAlbums, totalAlbums, monthlyTotalAlbums } =
  storeToRefs(useWrappedStore());

const top = computed(() => {
  return props.month === "all"
    ? topAlbums.value
    : (monthlyTopAlbums.value[props.month] ?? []);
});

const albumsCount = computed(() => {
  return props.month === "all"
    ? totalAlbums.value
    : (monthlyTotalAlbums.value[props.month] ?? 0);
});
</script>
