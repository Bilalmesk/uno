package store

import "testing"

// The grouped view is what the window draws: seasons in order, episodes in
// order, quality variants together, and the holes named.
func TestVaultSeriesGroupsSeasonsEpisodesAndHoles(t *testing.T) {
	st := openTest(t)
	put := func(msgID, season, episode, end int, quality string) {
		t.Helper()
		if err := st.PutVaultItem(VaultItem{
			PeerKey: "chat:9", MsgID: msgID, SeriesKey: "show", Title: "Show",
			Season: season, Episode: episode, EpisodeEnd: end, Quality: quality,
		}); err != nil {
			t.Fatalf("put %d: %v", msgID, err)
		}
	}
	put(101, 1, 2, 0, "1080p")
	put(102, 1, 1, 0, "1080p")
	put(103, 1, 1, 0, "720p")
	put(104, 1, 4, 0, "1080p")
	put(201, 2, 1, 0, "1080p")

	series, err := st.VaultSeriesOf("chat:9")
	if err != nil {
		t.Fatalf("series: %v", err)
	}
	if len(series) != 1 {
		t.Fatalf("%d series, want 1", len(series))
	}
	if len(series[0].Seasons) != 2 {
		t.Fatalf("%d seasons, want 2", len(series[0].Seasons))
	}
	s1 := series[0].Seasons[0]
	if s1.Season != 1 {
		t.Fatalf("first season is %d, want 1", s1.Season)
	}
	if len(s1.Episodes) != 4 {
		t.Fatalf("%d episode rows, want 4", len(s1.Episodes))
	}
	// Episodes come out in order, with the two qualities of episode 1 together.
	if s1.Episodes[0].Episode != 1 || s1.Episodes[1].Episode != 1 || s1.Episodes[2].Episode != 2 {
		t.Fatalf("episodes are out of order: %+v", s1.Episodes)
	}
	if len(s1.Qualities) != 2 || s1.Qualities[0] != "1080p" || s1.Qualities[1] != "720p" {
		t.Fatalf("qualities are %v, want [1080p 720p]", s1.Qualities)
	}
	if len(s1.Missing) != 1 || s1.Missing[0] != 3 {
		t.Fatalf("missing is %v, want [3]", s1.Missing)
	}
}

// A series the person has matched carries that decision into the view, and a
// film (season 0, no episode) is still a series entry rather than being dropped.
func TestVaultSeriesCarriesTheMatchAndKeepsFilms(t *testing.T) {
	st := openTest(t)
	if err := st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 1, SeriesKey: "dune", Title: "Dune", Year: 2021, Quality: "2160p"}); err != nil {
		t.Fatalf("put film: %v", err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "dune", TMDbID: 438631, Title: "Dune", Year: 2021, Confirmed: true}); err != nil {
		t.Fatalf("match: %v", err)
	}
	series, err := st.VaultSeriesOf("chat:9")
	if err != nil {
		t.Fatalf("series: %v", err)
	}
	if len(series) != 1 {
		t.Fatalf("%d series, want 1", len(series))
	}
	if series[0].Match == nil || series[0].Match.TMDbID != 438631 {
		t.Fatalf("the match did not reach the view: %+v", series[0].Match)
	}
	if len(series[0].Seasons) != 1 || len(series[0].Seasons[0].Missing) != 0 {
		t.Fatalf("a film was given seasons or holes: %+v", series[0].Seasons)
	}
}

// Two spellings of one title must produce one series, not two.
func TestVaultSeriesMergesSpellings(t *testing.T) {
	st := openTest(t)
	_ = st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 1, SeriesKey: "اوراق الموت", Title: "أوراق الموت", Season: 1, Episode: 1, Quality: "1080p"})
	_ = st.PutVaultItem(VaultItem{PeerKey: "chat:9", MsgID: 2, SeriesKey: "اوراق الموت", Title: "اوراق الموت", Season: 1, Episode: 2, Quality: "1080p"})
	series, _ := st.VaultSeriesOf("chat:9")
	if len(series) != 1 || len(series[0].Seasons[0].Episodes) != 2 {
		t.Fatalf("the two spellings did not merge: %+v", series)
	}
}
