<template>
  <main class="mx-auto mt-20 w-full max-w-4xl px-4 py-16">
    <ClientOnly>
      <section class="font-wrapped flex flex-col gap-8">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <NuxtLinkLocale
            :to="backLink"
            class="text-wrapped-fg inline-flex min-h-11 items-center gap-2 text-[17px] font-bold underline-offset-4 hover:underline"
          >
            <ArrowLeftIcon aria-hidden="true" class="size-4.5" />
            {{ $t("music-history.entity.back") }}
          </NuxtLinkLocale>
        </div>

        <SharedMonthSelector :selected-month="month" />

        <div v-if="album" class="flex flex-col gap-8">
          <header class="flex flex-col gap-4">
            <WrappedEntityScope />
            <div class="flex flex-wrap items-center gap-x-7 gap-y-5">
              <WrappedAlbumCover
                v-if="album.spotifyAlbumId"
                :key="album.key"
                :spotify-album-id="album.spotifyAlbumId"
                linked
                class="w-28 shrink-0"
              />
              <h1 class="slide-display m-0 text-[clamp(3rem,12vw,7.5rem)]">
                {{ album.albumName }}
              </h1>
              <span
                class="bg-wrapped-lime text-wrapped-ink rounded-full px-5 py-2.5 text-[22px] font-bold"
              >
                {{ $t("music-history.search.rank") }} #{{ album.rank }}
              </span>
            </div>
            <div class="flex flex-wrap gap-x-3 gap-y-1">
              <NuxtLinkLocale
                v-for="artist in album.artists"
                :key="artist"
                :to="artistLink(artist)"
                class="ui-lk w-fit"
              >
                {{ artist }}
              </NuxtLinkLocale>
            </div>
          </header>

          <div class="grid grid-cols-2 gap-2.5 md:grid-cols-3 md:gap-4">
            <div
              class="ui-card bg-wrapped-orange text-wrapped-ink col-span-2 md:col-span-1"
            >
              <div class="ui-card-lb">
                {{ $t("music-history.search.time") }}
              </div>
              <div class="ui-card-val">
                {{ formatDuration(album.msPlayed) }}
              </div>
            </div>
            <div class="ui-card bg-wrapped-purple text-wrapped-cream">
              <div class="ui-card-lb">
                {{ $t("music-history.search.plays") }}
              </div>
              <div class="ui-card-val">{{ album.playCount }}</div>
            </div>
            <div class="ui-card bg-wrapped-lime text-wrapped-ink">
              <div class="ui-card-lb">
                {{ $t("music-history.search.firstPlay") }}
              </div>
              <div class="ui-card-val">
                {{
                  formatDate(album.firstPlayDate, $i18n.locale, {
                    month: "short",
                    day: "numeric",
                  })
                }}
              </div>
            </div>
          </div>

          <WrappedEntityTracksTable
            :tracks="tracks"
            :playlist-name="playlistName"
          />
        </div>

        <p v-else class="text-wrapped-fg/70 py-16 text-center text-sm">
          {{ $t("music-history.entity.not-found") }}
        </p>
      </section>
    </ClientOnly>
  </main>
</template>

<script lang="ts" setup>
import { ArrowLeftIcon } from "@heroicons/vue/24/outline";

definePageMeta({
  middleware: ["wrapped"],
});

const route = useRoute();
const localePath = useLocalePath();
const { artistLink } = useWrappedEntityLinks();

const key = computed(() => String(route.params.key));
const month = useWrappedMonth();
const musicHistoryStore = useMusicHistoryStore();
const { history } = storeToRefs(musicHistoryStore);
const index = computed(() =>
  buildWrappedSearchIndex(history.value ?? [], month.value),
);

const album = computed(() =>
  index.value.albums.find((candidate) => candidate.key === key.value),
);
const tracks = computed(() =>
  album.value
    ? getWrappedEntryTracks(index.value, {
        type: "album",
        key: album.value.key,
      })
    : [],
);
const playlistName = usePlaylistName(
  "entity",
  month,
  computed(() => album.value?.albumName),
);

const backLink = computed(() =>
  localePath({
    path: "/",
    query: { category: "albums", month: route.query.month },
  }),
);
</script>
