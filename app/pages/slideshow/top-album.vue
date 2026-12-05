<template>
  <WrappedSlideshowSlide>
    <p
      :style="style(100)"
      class="slide-kicker relative mt-[clamp(1rem,4vh,3.5rem)]"
    >
      {{ $t("slideshow.topAlbum.title") }}
    </p>

    <ClientOnly>
      <template v-if="topAlbum">
        <div
          :style="style(350)"
          class="relative mt-7 aspect-square max-h-[34dvh]"
          style="width: clamp(130px, min(62vw, 34dvh), 320px)"
        >
          <div
            class="bg-wrapped-purple absolute left-4 top-4 aspect-square w-full rounded-lg"
            aria-hidden="true"
          />
          <div
            class="bg-wrapped-orange absolute left-2 top-2 aspect-square w-full rounded-lg"
            aria-hidden="true"
          />
          <WrappedAlbumCover
            :spotify-album-id="topAlbum.spotifyAlbumId"
            linked
            class="absolute left-0 top-0 z-10 w-full rounded-lg"
          />
        </div>

        <div class="mt-12 flex flex-col gap-2.5">
          <div
            :style="style(600)"
            class="slide-display wrap-anywhere text-[clamp(2rem,10vw,3.875rem)] leading-none"
          >
            {{ topAlbum.albumName }}
          </div>
          <div
            :style="style(750)"
            class="text-[clamp(1.1rem,4.5vw,1.625rem)] font-medium"
          >
            {{ formatTrackArtists(topAlbum, 2) }}
          </div>
          <div :style="style(950)" class="mt-2 flex flex-wrap gap-2.5">
            <span
              class="bg-wrapped-ink text-wrapped-lime rounded-full px-5 py-2.5 text-[clamp(1rem,4.5vw,1.375rem)] font-bold"
            >
              {{ formatDuration(topAlbum.msPlayed) }}
              {{ $t("slideshow.common.listened") }}
            </span>
            <span
              class="border-wrapped-ink text-wrapped-ink rounded-full border-2 px-5 py-2.5 text-[clamp(1rem,4.5vw,1.375rem)] font-bold"
            >
              {{ topAlbum.playCount }} {{ playsLabel }}
            </span>
          </div>
        </div>

        <p :style="style(1300)" class="slide-sub mt-auto max-w-[24rem]">
          {{ $t("slideshow.topAlbum.subtitle") }}
        </p>
      </template>

      <p v-else class="slide-sub mt-auto max-w-[24rem]">
        {{ $t("slideshow.topAlbum.unavailable") }}
      </p>
    </ClientOnly>
  </WrappedSlideshowSlide>
</template>

<script lang="ts" setup>
const { style } = useAnimationOnLoad();

useSeoMeta({
  title: $t("slideshow.topAlbum.seo.title"),
  description: $t("slideshow.topAlbum.seo.description"),
});

const wrappedStore = useWrappedStore();
const topAlbum = computed(() => wrappedStore.topAlbums[0]);

const playsLabel = computed(() =>
  (topAlbum.value?.playCount ?? 0) > 1
    ? $t("slideshow.common.plays")
    : $t("slideshow.common.play"),
);
</script>
