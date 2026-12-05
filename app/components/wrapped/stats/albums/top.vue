<template>
  <section class="font-wrapped flex flex-col gap-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2
        class="font-display m-0 text-[30px] uppercase leading-none md:text-[44px]"
      >
        {{ $t("music-history.stats.albumsTable.title", { count: top.length }) }}
      </h2>
      <WrappedStatsPlaylistButton
        v-if="playlistTracks.length"
        :tracks="playlistTracks"
        :name="playlistName"
      />
    </div>

    <div class="ui-table hidden md:block">
      <div
        class="ui-th"
        style="
          grid-template-columns:
            56px 48px minmax(160px, 1.6fr) minmax(160px, 1.4fr)
            130px 100px 140px;
        "
      >
        <span>{{
          $t("music-history.stats.albumsTable.columns.position")
        }}</span>
        <span></span>
        <span>{{ $t("music-history.stats.albumsTable.columns.album") }}</span>
        <span>{{ $t("music-history.stats.albumsTable.columns.artist") }}</span>
        <span>{{
          $t("music-history.stats.albumsTable.columns.playTime")
        }}</span>
        <span>{{ $t("music-history.stats.albumsTable.columns.plays") }}</span>
        <span>{{
          $t("music-history.stats.albumsTable.columns.firstPlay")
        }}</span>
      </div>
      <NuxtLinkLocale
        v-for="album in top"
        :key="album.key"
        :to="albumLink(album.key)"
        class="ui-tr"
        style="
          grid-template-columns:
            56px 48px minmax(160px, 1.6fr) minmax(160px, 1.4fr)
            130px 100px 140px;
        "
      >
        <span :class="['ui-rk', { 'ui-rk-top': album.rank <= 3 }]">{{
          album.rank
        }}</span>
        <WrappedAlbumCover :spotify-album-id="album.spotifyAlbumId" />
        <span class="ui-lk">{{ album.albumName }}</span>
        <span class="ui-tx">{{ formatTrackArtists(album, 2) }}</span>
        <span class="ui-nu">{{ formatDuration(album.msPlayed) }}</span>
        <span class="ui-nu">{{ album.playCount }}</span>
        <span class="ui-nu">{{
          formatDate(album.firstPlayDate, $i18n.locale)
        }}</span>
      </NuxtLinkLocale>
    </div>

    <div class="md:hidden">
      <NuxtLinkLocale
        v-for="album in top"
        :key="album.key"
        :to="albumLink(album.key)"
        class="min-h-15 border-wrapped-fg/10 text-wrapped-fg grid grid-cols-[36px_48px_minmax(0,1fr)_auto] items-center gap-3 border-b px-4 py-1.5 no-underline"
      >
        <span
          :class="['ui-rk text-[22px]', { 'ui-rk-top': album.rank <= 3 }]"
          >{{ album.rank }}</span
        >
        <WrappedAlbumCover :spotify-album-id="album.spotifyAlbumId" />
        <span class="min-w-0">
          <span class="block truncate text-base font-bold">{{
            album.albumName
          }}</span>
          <span class="text-wrapped-fg/80 block truncate text-sm">{{
            formatTrackArtists(album, 2)
          }}</span>
        </span>
        <span class="text-wrapped-fg/80 text-sm">{{
          formatDuration(album.msPlayed)
        }}</span>
      </NuxtLinkLocale>
    </div>
  </section>
</template>

<script lang="ts" setup>
const props = defineProps<{
  top: RankedAlbum[];
  month: number | "all";
}>();

const { albumLink } = useWrappedEntityLinks();
const playlistName = usePlaylistName("albums", toRef(props, "month"));
const albumIndex = useWrappedAlbums(toRef(props, "month"));

// The export is one track per album: the most-played one inside the album,
// in album ranking order. The index is rebuilt from the raw history because
// the store only keeps the truncated ranking, not per-album track detail.
const playlistTracks = computed((): TopTrack[] =>
  props.top
    .map(
      (album) =>
        computeAlbumTopTracks(
          albumIndex.value.tracksByAlbum.get(album.key) ?? [],
        )[0],
    )
    .filter((track): track is TopTrack => !!track),
);
</script>
