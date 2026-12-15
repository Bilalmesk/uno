package store

import "testing"

// Scanning a channel twice must not double it, and the watermark only moves
// forward.
func TestRescanningDoesNotDoubleAChannel(t *testing.T) {
	st := openTest(t)
	it := VaultItem{PeerKey: "chat:9", MsgID: 100, SeriesKey: "the-sniffer", Title: "The Sniffer", Season: 1, Episode: 1, Quality: "1080p"}
	if err := st.PutVaultItem(it); err != nil {
		t.Fatalf("put: %v", err)
	}
	if err := st.PutVaultItem(it); err != nil {
		t.Fatalf("put again: %v", err)
	}
	items, err := st.VaultItems("chat:9")
	if err != nil {
		t.Fatalf("items: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("%d rows after a re-scan, want 1", len(items))
	}

	if err := st.SetScanWatermark("chat:9", 150, 1, false); err != nil {
		t.Fatalf("watermark: %v", err)
	}
	if err := st.SetScanWatermark("chat:9", 120, 0, false); err != nil {
		t.Fatalf("watermark backwards: %v", err)
	}
	state, _ := st.ScanStateOf("chat:9")
	if state.WatermarkID != 150 {
		t.Fatalf("watermark went back to %d, want 150", state.WatermarkID)
	}
	if state.ScannedRows != 1 {
		t.Fatalf("scanned rows is %d, want 1", state.ScannedRows)
	}
}

// A person's confirmed match outranks a later guess.
func TestAConfirmedMatchIsNeverOverwrittenByAGuess(t *testing.T) {
	st := openTest(t)
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 1234, IMDbID: "tt3326054", Title: "The Sniffer", Year: 2013, Confirmed: true}); err != nil {
		t.Fatalf("set confirmed: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 9999, Title: "Something Else", Year: 2020}); err != nil {
		t.Fatalf("set guess: %v", err)
	}
	got, ok, _ := st.MatchOf("the-sniffer")
	if !ok {
		t.Fatal("the match disappeared")
	}
	if got.TMDbID != 1234 || got.Title != "The Sniffer" || got.Year != 2013 || !got.Confirmed {
		t.Fatalf("the guess overwrote the decision: %+v", got)
	}
	// A new confirmation does replace the old one.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 5555, Title: "The Sniffer (new)", Confirmed: true}); err != nil {
		t.Fatalf("re-confirm: %v", err)
	}
	got, _, _ = st.MatchOf("the-sniffer")
	if got.TMDbID != 5555 {
		t.Fatalf("a second confirmation did not replace the first: %+v", got)
	}
}

// The holes in a season are what a person wants to see: "episode 5 is missing",
// not just a list of what exists.
func TestMissingEpisodesFindsTheHoles(t *testing.T) {
	st := openTest(t)
	for _, e := range []int{1, 2, 4, 6} {
		if err := st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 100 + e, SeriesKey: "show", Title: "Show", Season: 1, Episode: e, Quality: "1080p"}); err != nil {
			t.Fatalf("put %d: %v", e, err)
		}
	}
	// A range covers 7 to 9 in one post.
	if err := st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 200, SeriesKey: "show", Title: "Show", Season: 1, Episode: 7, EpisodeEnd: 9, Quality: "1080p"}); err != nil {
		t.Fatalf("put range: %v", err)
	}
	gaps, err := st.MissingEpisodes("chat:9", "show")
	if err != nil {
		t.Fatalf("gaps: %v", err)
	}
	if len(gaps) != 1 || gaps[0].Season != 1 {
		t.Fatalf("gaps are %+v, want one season", gaps)
	}
	want := []int{3, 5}
	if len(gaps[0].Missing) != len(want) {
		t.Fatalf("missing are %v, want %v", gaps[0].Missing, want)
	}
	for i := range want {
		if gaps[0].Missing[i] != want[i] {
			t.Fatalf("missing are %v, want %v", gaps[0].Missing, want)
		}
	}
}

// Two quality variants of one episode are two rows, and neither is a gap.
func TestQualityVariantsAreSeparateRowsAndNotGaps(t *testing.T) {
	st := openTest(t)
	for _, q := range []string{"1080p", "720p"} {
		if err := st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 300, SeriesKey: "show", Title: "Show", Season: 1, Episode: 1, Quality: q}); err != nil {
			t.Fatalf("put %s: %v", q, err)
		}
	}
	items, _ := st.VaultItems("chat:9")
	if len(items) != 2 {
		t.Fatalf("%d rows for two qualities, want 2", len(items))
	}
	if gaps, _ := st.MissingEpisodes("chat:9", "show"); len(gaps) != 0 {
		t.Fatalf("a two-quality single episode reported gaps: %+v", gaps)
	}
}
