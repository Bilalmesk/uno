package store

import "testing"

// The case this exists for: a channel posts the same episode again, spelled a
// little differently, and the vault must show one series rather than two.
func TestASecondCopyOfAnEpisodeLandsUnderTheSeriesThatExists(t *testing.T) {
	st := openTest(t)
	clusters, err := st.VaultSeriesClusters()
	if err != nil {
		t.Fatalf("clusters: %v", err)
	}
	put := func(msgID int, title, quality string) {
		t.Helper()
		it := VaultItem{
			PeerKey: "chat:7", MsgID: msgID,
			SeriesKey: clusters.Resolve(title), Title: title,
			Season: 1, Episode: 1, Quality: quality,
		}
		if err := st.PutVaultItem(it); err != nil {
			t.Fatalf("put %q: %v", title, err)
		}
	}
	put(10, "Al Hayba", "1080p")
	put(11, "AlHayba", "720p") // the second copy, spelled without the space
	put(12, "AlHayba", "480p") // and the same misspelling again, as a channel does

	series, err := st.VaultSeriesOf("chat:7")
	if err != nil {
		t.Fatalf("series: %v", err)
	}
	if len(series) != 1 {
		t.Fatalf("%d series, want 1: %+v", len(series), series)
	}
	if got := series[0].Title; got != "Al Hayba" {
		t.Fatalf("series title is %q, want the spelling a person used", got)
	}
	if len(series[0].Seasons) != 1 || len(series[0].Seasons[0].Episodes) != 3 {
		t.Fatalf("want one season with both copies of the episode: %+v", series[0])
	}
}

// The control: two different series must not be fused, or the fix would trade
// a duplicate entry for two shows under one page.
func TestTwoSeriesAreNotFused(t *testing.T) {
	st := openTest(t)
	clusters, _ := st.VaultSeriesClusters()
	for i, title := range []string{"Al Hayba", "Al Nehaya"} {
		if err := st.PutVaultItem(VaultItem{
			PeerKey: "chat:7", MsgID: 20 + i,
			SeriesKey: clusters.Resolve(title), Title: title,
			Season: 1, Episode: 1, Quality: "1080p",
		}); err != nil {
			t.Fatalf("put %q: %v", title, err)
		}
	}
	series, err := st.VaultSeriesOf("chat:7")
	if err != nil {
		t.Fatalf("series: %v", err)
	}
	if len(series) != 2 {
		t.Fatalf("%d series, want 2: %+v", len(series), series)
	}
}
