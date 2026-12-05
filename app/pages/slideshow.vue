<template>
  <WrappedSlideshowLayout :items="items">
    <NuxtPage />
  </WrappedSlideshowLayout>
</template>

<script lang="ts" setup>
definePageMeta({
  middleware: ["wrapped"],
  layout: false,
});

const wrappedStore = useWrappedStore();

// Album slides only exist when the import carried album metadata: legacy
// archives skip both slides entirely rather than showing placeholders.
const hasAlbums = computed(() => wrappedStore.topAlbums.length > 0);

const albumSlides: Slide[] = [
  {
    slug: "top-album",
    duration: 6500,
    bg: "#D6FF3D",
    fg: "#121110",
  },
  {
    slug: "top-albums-list",
    duration: 8000,
    bg: "#121110",
    fg: "#F3EEE3",
  },
];

const items = computed<Slide[]>(() => [
  {
    slug: "",
    duration: 4000,
    bg: "#121110",
    fg: "#F3EEE3",
  },
  {
    slug: "total-time",
    duration: 5500,
    bg: "#FF5B2E",
    fg: "#121110",
  },
  {
    slug: "total-songs",
    duration: 5500,
    bg: "#F3EEE3",
    fg: "#121110",
  },
  {
    slug: "top-day",
    duration: 7500,
    bg: "#121110",
    fg: "#F3EEE3",
  },
  {
    slug: "top-hour",
    duration: 6500,
    bg: "#D6FF3D",
    fg: "#121110",
  },
  {
    slug: "top-song",
    duration: 6500,
    bg: "#5A3CEE",
    fg: "#F3EEE3",
  },
  {
    slug: "top-songs-list",
    duration: 8000,
    bg: "#121110",
    fg: "#F3EEE3",
  },
  {
    slug: "top-artist",
    duration: 6500,
    bg: "#FF5B2E",
    fg: "#121110",
  },
  {
    slug: "top-artists-list",
    duration: 8000,
    bg: "#F3EEE3",
    fg: "#121110",
  },
  ...(hasAlbums.value ? albumSlides : []),
  {
    slug: "top-genres",
    duration: 7500,
    bg: "#5A3CEE",
    fg: "#F3EEE3",
  },
  {
    slug: "summary",
    duration: 0,
    bg: "#121110",
    fg: "#F3EEE3",
  },
]);
</script>
