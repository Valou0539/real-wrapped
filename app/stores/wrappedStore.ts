export const useWrappedStore = defineStore(
  "wrapped",
  () => {
    const totalPlayTime = ref(0);
    const totalPlayCount = ref(0);
    const totalArtists = ref(0);
    const totalTracks = ref(0);
    const totalGenres = ref(0);
    const totalAlbums = ref(0);
    const topDate = ref<TopDate | undefined>(undefined);
    const dailyMsPlayed = ref<Record<string, number>>({});
    const hourlyMsPlayed = ref<number[]>([]);

    // Detailed stats
    const topArtists = ref<TopArtist[]>([]); // Top 100
    const topGenres = ref<TopGenre[]>([]); // Top 100
    const topTracks = ref<TopTrack[]>([]); // Top 200
    const topAlbums = ref<RankedAlbum[]>([]); // Top 50

    // Monthly stats
    const monthlyTotalPlayTime = ref<Record<string, number>>({});
    const monthlyTotalPlayCount = ref<Record<string, number>>({});
    const monthlyTotalArtists = ref<Record<string, number>>({});
    const monthlyTotalTracks = ref<Record<string, number>>({});
    const monthlyTotalGenres = ref<Record<string, number>>({});
    const monthlyTotalAlbums = ref<Record<string, number>>({});

    const monthlyTopTracks = ref<Record<string, TopTrack[]>>({}); // Top 40 per month
    const monthlyTopArtists = ref<Record<string, TopArtist[]>>({}); // Top 20 per month
    const monthlyTopGenres = ref<Record<string, TopGenre[]>>({}); // Top 20 per month
    const monthlyTopAlbums = ref<Record<string, RankedAlbum[]>>({}); // Top 20 per month

    const processVersion = ref<string>("");

    const isWrapped = computed(() => !!processVersion.value);

    const resetAll = () => {
      totalPlayTime.value = 0;
      totalPlayCount.value = 0;
      totalArtists.value = 0;
      totalTracks.value = 0;
      totalGenres.value = 0;
      totalAlbums.value = 0;
      topDate.value = undefined;
      dailyMsPlayed.value = {};
      hourlyMsPlayed.value = [];
      topArtists.value = [];
      topGenres.value = [];
      topTracks.value = [];
      topAlbums.value = [];
      monthlyTotalPlayTime.value = {};
      monthlyTotalPlayCount.value = {};
      monthlyTotalArtists.value = {};
      monthlyTotalTracks.value = {};
      monthlyTotalGenres.value = {};
      monthlyTotalAlbums.value = {};
      monthlyTopTracks.value = {};
      monthlyTopArtists.value = {};
      monthlyTopGenres.value = {};
      monthlyTopAlbums.value = {};
      processVersion.value = "";
    };

    return {
      totalPlayTime,
      totalPlayCount,
      totalArtists,
      totalTracks,
      totalGenres,
      totalAlbums,
      topDate,
      dailyMsPlayed,
      hourlyMsPlayed,
      topArtists,
      topGenres,
      topTracks,
      topAlbums,
      monthlyTotalPlayTime,
      monthlyTotalPlayCount,
      monthlyTotalArtists,
      monthlyTotalTracks,
      monthlyTotalGenres,
      monthlyTotalAlbums,
      monthlyTopTracks,
      monthlyTopArtists,
      monthlyTopGenres,
      monthlyTopAlbums,
      processVersion,
      isWrapped,
      resetAll,
    };
  },
  {
    persist: {
      storage: piniaPluginPersistedstate.localStorage(),
    },
  },
);
