<template>
  <span ref="root" class="block shrink-0">
    <a
      v-if="cover && linked"
      :href="cover.albumUrl"
      target="_blank"
      rel="noopener noreferrer"
      class="flex flex-col items-start gap-2"
      :aria-label="$t('music-history.spotify.open-album')"
    >
      <img
        :src="cover.imageUrl"
        alt=""
        class="aspect-square w-full rounded object-contain shadow-[0_18px_40px_rgba(0,0,0,0.35)] md:rounded-lg"
        @error="cover = null"
      />
      <span class="inline-flex rounded bg-white px-1.5 py-0.5">
        <img
          src="/spotify-logo.svg"
          alt="Spotify"
          class="w-18 h-auto max-w-full"
        />
      </span>
    </a>
    <span
      v-else
      class="block aspect-square w-full overflow-hidden rounded-md bg-[repeating-linear-gradient(135deg,#F3EEE3_0_6px,#E4DDCE_6px_12px)]"
    >
      <img
        v-if="cover"
        :src="cover.imageUrl"
        alt=""
        loading="lazy"
        class="size-full object-cover"
        @error="cover = null"
      />
    </span>
  </span>
</template>

<script lang="ts" setup>
const props = withDefaults(
  defineProps<{ spotifyAlbumId?: string; linked?: boolean }>(),
  { linked: false },
);

const root = useTemplateRef("root");
const cover = shallowRef<SpotifyCover | null>(null);
let observer: IntersectionObserver | undefined;
let cleanup: (() => void) | undefined;

const observe = () => {
  observer?.disconnect();
  observer = undefined;
  if (!props.spotifyAlbumId) return;
  observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer?.disconnect();
      observer = undefined;
      cleanup = load();
    },
    { rootMargin: "200px" },
  );
  if (root.value) observer.observe(root.value);
};

const load = () => {
  let active = true;
  const id = props.spotifyAlbumId;
  // No id, no request: the striped fallback stays.
  if (!id) return () => {};
  fetchSpotifyAlbumCover(id).then((result) => {
    if (active) cover.value = result;
  });

  return () => {
    active = false;
  };
};

onMounted(observe);

watch(
  () => props.spotifyAlbumId,
  () => {
    cover.value = null;
    cleanup?.();
    cleanup = undefined;
    observe();
  },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  cleanup?.();
});
</script>
