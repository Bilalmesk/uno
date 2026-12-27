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

	if err := st.FinishVaultScan("chat:9", 150, 1, "vault-scan-cursor:chat:9"); err != nil {
		t.Fatalf("watermark: %v", err)
	}
	if err := st.FinishVaultScan("chat:9", 120, 0, "vault-scan-cursor:chat:9"); err != nil {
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

// The kind is part of what was confirmed. A guess that decides a film is a
// series must not relabel it, and a real confirmation afterwards still does.
func TestAConfirmedKindIsNeverRelabelledByAGuess(t *testing.T) {
	st := openTest(t)
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 100, Title: "DUMMY Film", MediaKind: "movie", LocalTitle: "اسم فيلم", Confirmed: true}); err != nil {
		t.Fatalf("set confirmed film: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 999, Title: "DUMMY Series", MediaKind: "tv"}); err != nil {
		t.Fatalf("set guess: %v", err)
	}
	got, ok, _ := st.MatchOf("the-sniffer")
	if !ok {
		t.Fatal("the match disappeared")
	}
	if got.MediaKind != "movie" || got.TMDbID != 100 || got.Title != "DUMMY Film" {
		t.Fatalf("the guess relabelled the confirmed film: %+v", got)
	}
	if got.LocalTitle != "اسم فيلم" {
		t.Fatalf("the confirmed name was dropped by a guess: %+v", got)
	}
	// An explicit confirmation of a series does replace it, kind included.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 200, Title: "DUMMY Series", MediaKind: "tv", Confirmed: true}); err != nil {
		t.Fatalf("re-confirm: %v", err)
	}
	got, _, _ = st.MatchOf("the-sniffer")
	if got.MediaKind != "tv" || got.TMDbID != 200 {
		t.Fatalf("a real confirmation did not replace the kind: %+v", got)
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

// A whole season is built from the index, so the query has to give the queue
// exactly what it needs and nothing else: the message, the episode, the quality
// and the cost. Another season, another quality or another channel must not
// leak into it.
func TestSeasonEpisodesReturnsOneSeasonAtOneQuality(t *testing.T) {
	st := openTest(t)
	put := func(msgID, season, episode int, quality string, size int64) {
		t.Helper()
		if err := st.PutVaultItem(VaultItem{
			PeerKey: "channel:9", MsgID: msgID, SeriesKey: "the gift", Season: season,
			Episode: episode, Quality: quality, Title: "The Gift", Size: size, FileID: int64(msgID) * 10,
		}); err != nil {
			t.Fatalf("put %d: %v", msgID, err)
		}
	}
	put(101, 1, 1, "1080p", 100)
	put(102, 1, 2, "1080p", 200)
	put(103, 2, 1, "1080p", 300) // another season
	put(104, 1, 3, "720p", 400)  // another quality
	if err := st.PutVaultItem(VaultItem{PeerKey: "channel:10", MsgID: 105, SeriesKey: "the gift", Season: 1, Episode: 4, Quality: "1080p", Size: 500}); err != nil {
		t.Fatal(err)
	}

	got, err := st.SeasonEpisodes("channel:9", "the gift", 1, "1080p")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("season 1 at 1080p = %d episodes, want 2: %+v", len(got), got)
	}
	if got[0].Episode != 1 || got[0].MsgID != 101 || got[0].Size != 100 || got[0].FileID != 1010 {
		t.Fatalf("first episode = %+v", got[0])
	}
	if got[1].Episode != 2 || got[1].MsgID != 102 || got[1].Size != 200 {
		t.Fatalf("second episode = %+v", got[1])
	}
	if got[0].Episode > got[1].Episode {
		t.Fatal("episodes came back out of order")
	}
}

// A finished scan commits its watermark and clears its resume cursor in one
// transaction. A cursor that outlived its watermark would start the next scan at
// a floor the committed watermark has moved past; a watermark that outlived its
// cursor would leave a scan resuming below what it already parsed.
func TestFinishVaultScanWritesTheWatermarkAndClearsTheCursor(t *testing.T) {
	st, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const key = "vault-scan-cursor:chat:9"
	if err := st.PutKV(key, "201:0:300"); err != nil {
		t.Fatal(err)
	}
	if err := st.FinishVaultScan("chat:9", 300, 5, key); err != nil {
		t.Fatal(err)
	}
	state, err := st.ScanStateOf("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if state.WatermarkID != 300 || !state.Complete || state.ScannedRows != 5 {
		t.Fatalf("the finished scan recorded %+v", state)
	}
	if raw, ok := st.GetKV(key); ok && raw != "" {
		t.Fatalf("the cursor outlived the scan that finished: %q", raw)
	}

	// A later finish cannot lower the watermark, and its rows are added to the
	// count the channel already has.
	if err := st.FinishVaultScan("chat:9", 250, 2, key); err != nil {
		t.Fatal(err)
	}
	state, err = st.ScanStateOf("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if state.WatermarkID != 300 || state.ScannedRows != 7 {
		t.Fatalf("a second finish recorded %+v", state)
	}
}

// A scan that ran out of its budget is a pause, not a failure: the page it last
// committed left a cursor behind, and the next press continues from it instead of
// starting at the top. The watermark does not move until the scan reaches the
// beginning of the channel, so a deadline must leave it exactly where it was.
func TestAScanThatStoppedAtItsDeadlineLeavesAResumeCursor(t *testing.T) {
	st, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const peer = "chat:12"
	const key = "vault-scan-cursor:chat:12"

	// The per-page commit: offset:minID:newest, pointing past the page that was
	// just parsed. This is what a scan writes before its next request, so it is
	// what exists when the deadline stops it between two pages.
	if err := st.PutKV(key, "150:100:400"); err != nil {
		t.Fatal(err)
	}
	state, cursor, err := st.ScanStateAndCursor(peer, key)
	if err != nil {
		t.Fatal(err)
	}
	if cursor != "150:100:400" {
		t.Fatalf("a scan that stopped at its deadline left cursor %q, so the next press would start at the top", cursor)
	}
	if state.WatermarkID != 0 || state.Complete {
		t.Fatalf("a scan that never finished moved the watermark: %+v", state)
	}

	// The next press reads the same state and cursor, which is the whole of what
	// it needs to resume: nothing here has to be reconstructed from the messages.
	again, sameCursor, err := st.ScanStateAndCursor(peer, key)
	if err != nil {
		t.Fatal(err)
	}
	if sameCursor != cursor || again.WatermarkID != state.WatermarkID {
		t.Fatalf("the checkpoint did not survive the read: %+v %q", again, sameCursor)
	}

	// Reaching the beginning finishes the scan: the watermark lands once and the
	// cursor goes in the same transaction.
	if err := st.FinishVaultScan(peer, 400, 900, key); err != nil {
		t.Fatal(err)
	}
	done, leftover, err := st.ScanStateAndCursor(peer, key)
	if err != nil {
		t.Fatal(err)
	}
	if done.WatermarkID != 400 || !done.Complete || done.ScannedRows != 900 {
		t.Fatalf("the finished scan recorded %+v", done)
	}
	if leftover != "" {
		t.Fatalf("a finished scan left a cursor behind: %q", leftover)
	}
}

// The Arabic name of a title is kept beside the title, not instead of it: a
// series page read in Arabic reads in Arabic, and the name a person types into
// a search box is still the English one.
func TestTheArabicTitleSitsBesideTheTitle(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 42, Title: "The Sniffer",
		LocalTitle: "الشمّام", Year: 2013, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	m, ok, err := st.MatchOf("the-sniffer")
	if err != nil || !ok {
		t.Fatalf("match missing: %v %v", ok, err)
	}
	if m.Title != "The Sniffer" || m.LocalTitle != "الشمّام" {
		t.Fatalf("match = %q / %q, want the English title and the Arabic name", m.Title, m.LocalTitle)
	}

	// A later write that carries no Arabic name - a re-match that found none -
	// cannot erase the one that is already known.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-sniffer", TMDbID: 42, Title: "The Sniffer", Year: 2013}); err != nil {
		t.Fatal(err)
	}
	m, _, err = st.MatchOf("the-sniffer")
	if err != nil {
		t.Fatal(err)
	}
	if m.LocalTitle != "الشمّام" {
		t.Fatalf("the Arabic name was erased by a write that did not carry one: %q", m.LocalTitle)
	}
}

// An Arabic name belongs to the title it was fetched for. Confirming the same
// series as something else must not carry the previous match's Arabic name onto
// the new one, and a fresh translation must still be taken.
func TestAnArabicNameDoesNotFollowANewMatch(t *testing.T) {
	st := openTest(t)
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 100, Title: "DUMMY A", LocalTitle: "اسم أ", Year: 2020, Confirmed: true}); err != nil {
		t.Fatalf("first match: %v", err)
	}
	// A new identity confirmed without a translation: the old name is not this
	// title's name, so it goes.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 101, Title: "DUMMY B", Year: 2021, Confirmed: true}); err != nil {
		t.Fatalf("second match: %v", err)
	}
	m, _, err := st.MatchOf("the-gift")
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if m.TMDbID != 101 || m.Title != "DUMMY B" {
		t.Fatalf("match = %d %q, want the new identity", m.TMDbID, m.Title)
	}
	if m.LocalTitle != "" {
		t.Fatalf("local title = %q, want it cleared with the identity it belonged to", m.LocalTitle)
	}

	// Re-confirming the same identity without a translation keeps the name it
	// already has: nothing moved, so nothing is lost.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 101, Title: "DUMMY B", LocalTitle: "اسم ب", Confirmed: true}); err != nil {
		t.Fatalf("third match: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 101, Title: "DUMMY B", Confirmed: true}); err != nil {
		t.Fatalf("fourth match: %v", err)
	}
	m, _, _ = st.MatchOf("the-gift")
	if m.LocalTitle != "اسم ب" {
		t.Fatalf("local title = %q, want the name kept for the same identity", m.LocalTitle)
	}
}

// TMDb numbers a film and a series in the same space, so the same number with a
// different kind is a different title: an Arabic name fetched for one must not
// stay on the other.
func TestAnArabicNameDoesNotSurviveADifferentKind(t *testing.T) {
	st := openTest(t)
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 100, Title: "DUMMY Film", LocalTitle: "اسم فيلم", MediaKind: "movie", Year: 2020, Confirmed: true}); err != nil {
		t.Fatalf("film: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 100, Title: "DUMMY Series", MediaKind: "tv", Confirmed: true}); err != nil {
		t.Fatalf("series: %v", err)
	}
	m, _, _ := st.MatchOf("the-gift")
	if m.MediaKind != "tv" || m.Title != "DUMMY Series" {
		t.Fatalf("match = %q %q, want the series", m.MediaKind, m.Title)
	}
	if m.LocalTitle != "" {
		t.Fatalf("local title = %q, want it cleared: the name belonged to the film", m.LocalTitle)
	}
	// The same identity and kind keeps the name it has.
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 100, Title: "DUMMY Series", LocalTitle: "اسم مسلسل", MediaKind: "tv", Confirmed: true}); err != nil {
		t.Fatalf("translation: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the-gift", TMDbID: 100, Title: "DUMMY Series", MediaKind: "tv", Confirmed: true}); err != nil {
		t.Fatalf("reconfirm: %v", err)
	}
	m, _, _ = st.MatchOf("the-gift")
	if m.LocalTitle != "اسم مسلسل" {
		t.Fatalf("local title = %q, want the series' own name kept", m.LocalTitle)
	}
}
