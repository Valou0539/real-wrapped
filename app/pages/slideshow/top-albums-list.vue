<template>
  <WrappedSlideshowSlide>
    <h2
      :style="style(100)"
      class="slide-display mt-[clamp(1rem,4vh,3.5rem)] text-[clamp(2.6rem,12vw,4rem)]"
    >
      {{ $t("slideshow.topAlbumsList.title") }}<br /><span
        class="text-wrapped-orange"
        >{{ $t("slideshow.topAlbumsList.titleAccent") }}</span
      >
    </h2>

    <div class="mt-auto flex flex-col">
      <ClientOnly>
        <div
          v-for="(album, index) in top5Albums"
          :key="album.key"
          :style="style(350 + index * 150)"
          class="border-wrapped-cream/25 grid grid-cols-[clamp(3rem,15vw,5.25rem)_auto_minmax(0,1fr)] items-center gap-3 border-t py-[clamp(0.7rem,2vh,1.125rem)]"
        >
          <div
            class="slide-display text-wrapped-orange text-[clamp(3rem,14vw,4.75rem)] leading-none"
          >
            {{ index + 1 }}
          </div>
          <WrappedAlbumCover
            :spotify-album-id="album.spotifyAlbumId"
            linked
            class="w-[clamp(2.75rem,11vw,3.5rem)]!"
          />
          <div>
            <div
              class="wrap-anywhere text-[clamp(1.1rem,4.5vw,1.5rem)] font-bold leading-tight"
            >
              {{ album.albumName }}
            </div>
            <div
              class="mt-1 text-[clamp(0.85rem,3.5vw,1.0625rem)] font-medium opacity-85"
            >
              {{ formatTrackArtists(album, 2) }} ·
              {{ formatDuration(album.msPlayed) }}
            </div>
          </div>
        </div>
        <p v-if="!top5Albums.length" class="slide-sub mt-6 max-w-[24rem]">
          {{ $t("slideshow.topAlbumsList.unavailable") }}
        </p>
      </ClientOnly>
    </div>
  </WrappedSlideshowSlide>
</template>

<script lang="ts" setup>
const { style } = useAnimationOnLoad();

useSeoMeta({
  title: $t("slideshow.topAlbumsList.seo.title"),
  description: $t("slideshow.topAlbumsList.seo.description"),
});

const wrappedStore = useWrappedStore();
const top5Albums = computed(() => wrappedStore.topAlbums.slice(0, 5));
</script>
