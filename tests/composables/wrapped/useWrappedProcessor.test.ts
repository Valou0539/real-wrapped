import { setActivePinia, createPinia } from "pinia";
import { describe, it, expect, beforeEach } from "vitest";
import { useWrappedStore } from "~/stores/wrappedStore";

const createTrack = (
  endTime: string,
  trackName: string,
  extra: Record<string, unknown> = {},
) => ({
  endTime,
  artistName: "Artist",
  trackName,
  msPlayed: 180000,
  ...extra,
});

describe("useMusicHistoryProcessor", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("caps stored album rankings at 50 for the year and 20 per month", () => {
    // 60 distinct albums, all in January: both caps must bind.
    const tracks = Array.from({ length: 60 }, (_, index) =>
      createTrack("2025-01-10 10:00", `Track ${index}`, {
        albumName: `Album ${index}`,
      }),
    );

    useMusicHistoryProcessor().processHistory(tracks);
    const store = useWrappedStore();

    expect(store.totalAlbums).toBe(60);
    expect(store.monthlyTotalAlbums["0"]).toBe(60);
    expect(store.topAlbums).toHaveLength(50);
    expect(store.monthlyTopAlbums["0"]).toHaveLength(20);
    expect(store.topAlbums[0]?.rank).toBe(1);
    // A month without plays stays empty rather than undefined.
    expect(store.monthlyTopAlbums["5"]).toEqual([]);
    expect(store.monthlyTotalAlbums["5"]).toBe(0);
  });

  it("stores no album data for a legacy archive without album metadata", () => {
    const tracks = [createTrack("2025-03-01 10:00", "Plain")];

    useMusicHistoryProcessor().processHistory(tracks);
    const store = useWrappedStore();

    expect(store.topAlbums).toEqual([]);
    expect(store.totalAlbums).toBe(0);
  });
});
