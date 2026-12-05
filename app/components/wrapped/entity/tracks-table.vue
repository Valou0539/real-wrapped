<template>
  <section class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2
        class="font-display m-0 text-[30px] uppercase leading-none md:text-[44px]"
      >
        {{ $t("music-history.search.topTracks") }}
      </h2>
      <WrappedStatsPlaylistButton
        v-if="tracks.length"
        :tracks="tracks"
        :name="playlistName"
      />
    </div>
    <p v-if="!tracks.length" class="text-wrapped-fg/70 text-sm">
      {{ $t("music-history.search.noTracks") }}
    </p>
    <div v-else class="ui-table">
      <div
        class="ui-th"
        style="
          grid-template-columns:
            72px 96px 48px minmax(180px, 2fr)
            140px 110px;
        "
      >
        <span>{{ $t("music-history.entity.columns.rank") }}</span>
        <span>{{ $t("music-history.entity.columns.overallRank") }}</span>
        <span></span>
        <span>{{ $t("music-history.entity.columns.title") }}</span>
        <span>{{ $t("music-history.entity.columns.playTime") }}</span>
        <span>{{ $t("music-history.entity.columns.plays") }}</span>
      </div>
      <div
        v-for="track in tracks"
        :key="JSON.stringify([track.artistName, track.trackName])"
        class="ui-tr"
        style="
          grid-template-columns:
            72px 96px 48px minmax(180px, 2fr)
            140px 110px;
        "
      >
        <span class="ui-rk ui-rk-top">{{ track.rank }}</span>
        <span class="ui-nu text-wrapped-fg/85">#{{ track.overallRank }}</span>
        <WrappedTrackCover
          :artist="track.artistName"
          :track="track.trackName"
          :spotify-track-id="track.spotifyTrackId"
        />
        <span class="min-w-0">
          <NuxtLinkLocale
            :to="trackLink(track.artistName, track.trackName)"
            class="block truncate font-bold hover:underline"
          >
            {{ track.trackName }}
          </NuxtLinkLocale>
          <NuxtLinkLocale
            :to="artistLink(track.artistName)"
            class="text-wrapped-fg/80 block truncate text-sm hover:underline"
          >
            {{ track.artistName }}
          </NuxtLinkLocale>
        </span>
        <span class="ui-nu">{{ formatDuration(track.msPlayed) }}</span>
        <span class="ui-nu">{{ track.playCount }}</span>
      </div>
    </div>
  </section>
</template>

<script lang="ts" setup>
defineProps<{
  tracks: WrappedDetailTrack[];
  playlistName: string;
}>();

const { artistLink, trackLink } = useWrappedEntityLinks();
</script>
