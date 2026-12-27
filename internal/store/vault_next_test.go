package store

import "testing"

func seedSeason(t *testing.T, st *Store, peer, series string) {
	t.Helper()
	for _, it := range []VaultItem{
		{PeerKey: peer, MsgID: 501, SeriesKey: series, Title: "The Sniffer", Season: 1, Episode: 1, Quality: "1080p", Size: 700, FileID: 1},
		{PeerKey: peer, MsgID: 502, SeriesKey: series, Title: "The Sniffer", Season: 1, Episode: 2, Quality: "1080p", Size: 700, FileID: 2},
		{PeerKey: peer, MsgID: 503, SeriesKey: series, Title: "The Sniffer", Season: 1, Episode: 3, Quality: "720p", Size: 400, FileID: 3},
		{PeerKey: peer, MsgID: 601, SeriesKey: series, Title: "The Sniffer", Season: 2, Episode: 1, Quality: "1080p", Size: 700, FileID: 4},
	} {
		if err := st.PutVaultItem(it); err != nil {
			t.Fatalf("put %d: %v", it.MsgID, err)
		}
	}
}

// The next episode is the one after this message at the same quality, so an
// episode that ends goes on to the next instead of stopping the run.
func TestTheNextEpisodeIsTheOneAfter(t *testing.T) {
	st := openTest(t)
	seedSeason(t, st, "chat:9", "the-sniffer")
	next, series, season, ok, err := st.NextEpisode("chat:9", 501)
	if err != nil || !ok {
		t.Fatalf("next: ok=%v err=%v", ok, err)
	}
	if next.MsgID != 502 || series != "the-sniffer" || season != 1 {
		t.Fatalf("next = %d (%s s%d), want 502 in the-sniffer season 1", next.MsgID, series, season)
	}
}

// A quality that runs out does not stop the series: the next episode is taken
// from whatever quality it was posted in.
func TestAQualityThatRunsOutStillContinues(t *testing.T) {
	st := openTest(t)
	seedSeason(t, st, "chat:9", "the-sniffer")
	next, _, _, ok, err := st.NextEpisode("chat:9", 502)
	if err != nil || !ok {
		t.Fatalf("next: ok=%v err=%v", ok, err)
	}
	if next.MsgID != 503 || next.Quality != "720p" {
		t.Fatalf("next = %d at %s, want 503 at 720p", next.MsgID, next.Quality)
	}
}

// A post that covers a range of episodes is followed by the episode after the
// range, not by one that is inside the file already being watched.
func TestARangeIsFollowedByTheEpisodeAfterIt(t *testing.T) {
	st := openTest(t)
	for _, it := range []VaultItem{
		{PeerKey: "chat:9", MsgID: 701, SeriesKey: "the-sniffer", Title: "The Sniffer", Season: 1, Episode: 1, EpisodeEnd: 3, Quality: "1080p", Size: 2100, FileID: 7},
		{PeerKey: "chat:9", MsgID: 702, SeriesKey: "the-sniffer", Title: "The Sniffer", Season: 1, Episode: 2, Quality: "1080p", Size: 700, FileID: 8},
		{PeerKey: "chat:9", MsgID: 704, SeriesKey: "the-sniffer", Title: "The Sniffer", Season: 1, Episode: 4, Quality: "1080p", Size: 700, FileID: 9},
	} {
		if err := st.PutVaultItem(it); err != nil {
			t.Fatalf("put %d: %v", it.MsgID, err)
		}
	}
	next, _, _, ok, err := st.NextEpisode("chat:9", 701)
	if err != nil || !ok {
		t.Fatalf("next: ok=%v err=%v", ok, err)
	}
	if next.MsgID != 704 || next.Episode != 4 {
		t.Fatalf("next = %d (E%d), want 704 (E4) - E2 is inside the range", next.MsgID, next.Episode)
	}
}

// Two shows with one title are one parser key, so the year both rows carry is
// what keeps the run inside the show the person is watching.
func TestTheRunDoesNotCrossIntoAnotherYearOfTheSameTitle(t *testing.T) {
	st := openTest(t)
	for _, it := range []VaultItem{
		{PeerKey: "chat:9", MsgID: 801, SeriesKey: "the gift", Title: "The Gift", Year: 2024, Season: 1, Episode: 1, Quality: "1080p", Size: 700, FileID: 21},
		{PeerKey: "chat:9", MsgID: 802, SeriesKey: "the gift", Title: "The Gift", Year: 1999, Season: 1, Episode: 2, Quality: "1080p", Size: 700, FileID: 22},
	} {
		if err := st.PutVaultItem(it); err != nil {
			t.Fatalf("put %d: %v", it.MsgID, err)
		}
	}
	if next, _, _, ok, err := st.NextEpisode("chat:9", 801); err != nil || ok {
		t.Fatalf("the run crossed into another year: %+v ok=%v err=%v", next, ok, err)
	}
	// A row with no year cannot say which show it belongs to, and a run is not
	// lost over a fact the channel never posted.
	if err := st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 803, SeriesKey: "the gift", Title: "The Gift", Season: 1, Episode: 3, Quality: "1080p", Size: 700, FileID: 23}); err != nil {
		t.Fatalf("put 803: %v", err)
	}
	next, _, _, ok, err := st.NextEpisode("chat:9", 801)
	if err != nil || !ok || next.MsgID != 803 {
		t.Fatalf("an undated episode was not offered: %+v ok=%v err=%v", next, ok, err)
	}
}

// Two different files at the same episode and quality cannot be told apart, so
// the countdown offers neither rather than picking one for the person.
func TestTwoCopiesOfTheNextEpisodeOfferNothing(t *testing.T) {
	st := openTest(t)
	for _, it := range []VaultItem{
		{PeerKey: "chat:9", MsgID: 901, SeriesKey: "the gift", Title: "The Gift", Year: 2024, Season: 1, Episode: 1, Quality: "1080p", Size: 700, FileID: 31},
		{PeerKey: "chat:9", MsgID: 902, SeriesKey: "the gift", Title: "The Gift", Year: 2024, Season: 1, Episode: 2, Quality: "1080p", Size: 700, FileID: 32},
		{PeerKey: "chat:9", MsgID: 903, SeriesKey: "the gift", Title: "The Gift", Year: 2024, Season: 1, Episode: 2, Quality: "1080p", Size: 700, FileID: 33},
	} {
		if err := st.PutVaultItem(it); err != nil {
			t.Fatalf("put %d: %v", it.MsgID, err)
		}
	}
	if next, _, _, ok, err := st.NextEpisode("chat:9", 901); err != nil || ok {
		t.Fatalf("two copies were resolved to one: %+v ok=%v err=%v", next, ok, err)
	}
	// One of them is enough to be the next episode again.
	if _, err := st.db.Exec(`DELETE FROM vault_items WHERE peer_key = ? AND msg_id = ?`, "chat:9", 903); err != nil {
		t.Fatalf("delete: %v", err)
	}
	next, _, _, ok, err := st.NextEpisode("chat:9", 901)
	if err != nil || !ok || next.MsgID != 902 {
		t.Fatalf("the remaining copy was not offered: %+v ok=%v err=%v", next, ok, err)
	}
}

// After the last episode of a season the run continues into the next one, and
// after the last episode there is nothing to offer.
func TestTheRunContinuesIntoTheNextSeasonAndThenStops(t *testing.T) {
	st := openTest(t)
	seedSeason(t, st, "chat:9", "the-sniffer")
	next, _, season, ok, err := st.NextEpisode("chat:9", 503)
	if err != nil || !ok {
		t.Fatalf("next: ok=%v err=%v", ok, err)
	}
	if next.MsgID != 601 || season != 2 {
		t.Fatalf("next = %d in season %d, want 601 in season 2", next.MsgID, season)
	}
	if _, _, _, ok, _ := st.NextEpisode("chat:9", 601); ok {
		t.Fatal("the last episode offered a next one")
	}
}

// A message that is not a series episode has no next, and neither does a
// message in another conversation.
func TestAMessageThatIsNotAnEpisodeHasNoNext(t *testing.T) {
	st := openTest(t)
	seedSeason(t, st, "chat:9", "the-sniffer")
	if _, _, _, ok, _ := st.NextEpisode("chat:9", 999); ok {
		t.Fatal("an unknown message offered a next episode")
	}
	if _, _, _, ok, _ := st.NextEpisode("chat:8", 501); ok {
		t.Fatal("another conversation's message offered a next episode")
	}
}
