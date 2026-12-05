export const useMusicHistoryProcessor = () => {
  const wrappedStore = useWrappedStore();
  const appConfig = useAppConfig();

  const processHistory = (history: EnhancedMusicHistoryTrack[]) => {
    if (!history || history.length === 0) return;

    console.log("Starting history processing...");

    // Global Stats
    const totalPlayTime = history.reduce(
      (acc, track) => acc + track.msPlayed,
      0,
    );
    const totalPlayCount = history.length;

    const allArtists = computeTopArtists(history);
    const allGenres = computeTopGenres(history);
    const allTracks = computeTopTracks(history);
    const allAlbums = buildWrappedAlbumIndex(history, "all");

    const totalArtists = allArtists.length;
    const totalTracks = allTracks.length;
    const totalGenres = allGenres.length;
    const totalAlbums = allAlbums.albums.length;

    const topDate = computeTopDate(history);
    const dailyMsPlayed = computeDailyMsPlayed(history);
    const hourlyMsPlayed = computeHourlyMsPlayed(history);

    // Top Lists
    const topArtists = allArtists.slice(0, 100);
    const topGenres = allGenres.slice(0, 50);
    const topTracks = allTracks.slice(0, 200);
    const topAlbums = allAlbums.albums.slice(0, 50);

    // Monthly Stats
    const monthlyTopTracks: Record<string, TopTrack[]> = {};
    const monthlyTopArtists: Record<string, TopArtist[]> = {};
    const monthlyTopGenres: Record<string, TopGenre[]> = {};
    const monthlyTopAlbums: Record<string, RankedAlbum[]> = {};

    const monthlyTotalPlayTime: Record<string, number> = {};
    const monthlyTotalPlayCount: Record<string, number> = {};
    const monthlyTotalArtists: Record<string, number> = {};
    const monthlyTotalTracks: Record<string, number> = {};
    const monthlyTotalGenres: Record<string, number> = {};
    const monthlyTotalAlbums: Record<string, number> = {};

    for (let i = 0; i < 12; i++) {
      const monthHistory = filterHistoryByMonth(history, i);
      const monthKey = i.toString();

      if (monthHistory.length > 0) {
        const topTracks = computeTopTracks(monthHistory);
        const topArtists = computeTopArtists(monthHistory);
        const topGenres = computeTopGenres(monthHistory);
        // Album identities resolve against the whole year, so the index is
        // built from the full history scoped to the month, not monthHistory.
        const monthAlbums = buildWrappedAlbumIndex(history, i);

        monthlyTopTracks[monthKey] = topTracks.slice(0, 40);
        monthlyTopArtists[monthKey] = topArtists.slice(0, 20);
        monthlyTopGenres[monthKey] = topGenres.slice(0, 20);
        monthlyTopAlbums[monthKey] = monthAlbums.albums.slice(0, 20);
        monthlyTotalAlbums[monthKey] = monthAlbums.albums.length;

        monthlyTotalPlayTime[monthKey] = monthHistory.reduce(
          (acc, track) => acc + track.msPlayed,
          0,
        );
        monthlyTotalPlayCount[monthKey] = monthHistory.length;
        monthlyTotalArtists[monthKey] = topArtists.length;
        monthlyTotalTracks[monthKey] = topTracks.length;
        monthlyTotalGenres[monthKey] = topGenres.length;
      } else {
        monthlyTopTracks[monthKey] = [];
        monthlyTopArtists[monthKey] = [];
        monthlyTopGenres[monthKey] = [];
        monthlyTopAlbums[monthKey] = [];
        monthlyTotalPlayTime[monthKey] = 0;
        monthlyTotalPlayCount[monthKey] = 0;
        monthlyTotalArtists[monthKey] = 0;
        monthlyTotalTracks[monthKey] = 0;
        monthlyTotalGenres[monthKey] = 0;
        monthlyTotalAlbums[monthKey] = 0;
      }
    }

    // Update Store
    wrappedStore.totalPlayTime = totalPlayTime;
    wrappedStore.totalPlayCount = totalPlayCount;
    wrappedStore.totalArtists = totalArtists;
    wrappedStore.totalTracks = totalTracks;
    wrappedStore.totalGenres = totalGenres;
    wrappedStore.totalAlbums = totalAlbums;
    wrappedStore.topArtists = topArtists;
    wrappedStore.topGenres = topGenres;
    wrappedStore.topTracks = topTracks;
    wrappedStore.topAlbums = topAlbums;
    wrappedStore.topDate = topDate;
    wrappedStore.dailyMsPlayed = dailyMsPlayed;
    wrappedStore.hourlyMsPlayed = hourlyMsPlayed;
    wrappedStore.monthlyTopTracks = monthlyTopTracks;
    wrappedStore.monthlyTopArtists = monthlyTopArtists;
    wrappedStore.monthlyTopGenres = monthlyTopGenres;
    wrappedStore.monthlyTopAlbums = monthlyTopAlbums;

    wrappedStore.monthlyTotalPlayTime = monthlyTotalPlayTime;
    wrappedStore.monthlyTotalPlayCount = monthlyTotalPlayCount;
    wrappedStore.monthlyTotalArtists = monthlyTotalArtists;
    wrappedStore.monthlyTotalTracks = monthlyTotalTracks;
    wrappedStore.monthlyTotalGenres = monthlyTotalGenres;
    wrappedStore.monthlyTotalAlbums = monthlyTotalAlbums;

    wrappedStore.processVersion = appConfig.processVersion;

    console.log("History processing completed.");
  };

  return {
    processHistory,
  };
};
