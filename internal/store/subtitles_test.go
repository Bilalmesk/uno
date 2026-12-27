package store

import "testing"

// A subtitle file posted beside an episode is recorded against that episode,
// and rescanning the same message replaces it rather than doubling it.
func TestASubtitleBelongsToItsEpisode(t *testing.T) {
	st := openTest(t)
	sub := VaultSubtitle{PeerKey: "chat:9", MsgID: 900, SeriesKey: "the-gift", Title: "The Gift",
		Season: 1, Episode: 6, Language: "ar", Name: "The.Gift.S01E06.ar.srt", Size: 1200, FileID: 77}
	if err := st.PutVaultSubtitle(sub); err != nil {
		t.Fatalf("put: %v", err)
	}
	if err := st.PutVaultSubtitle(sub); err != nil {
		t.Fatalf("put again: %v", err)
	}
	subs, err := st.VaultSubtitles("chat:9")
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(subs) != 1 {
		t.Fatalf("%d rows after a re-scan, want 1", len(subs))
	}
	if subs[0].Episode != 6 || subs[0].Season != 1 || subs[0].Language != "ar" {
		t.Fatalf("subtitle = S%dE%d %q, want S1E6 ar", subs[0].Season, subs[0].Episode, subs[0].Language)
	}
}

// The count is episodes, not files: one episode with Arabic and English beside
// it is one episode carrying a subtitle.
func TestSubtitledEpisodesCountsEpisodes(t *testing.T) {
	st := openTest(t)
	for i, lang := range []string{"ar", "en"} {
		if err := st.PutVaultSubtitle(VaultSubtitle{PeerKey: "chat:9", MsgID: 900 + i, SeriesKey: "the-gift",
			Title: "The Gift", Season: 1, Episode: 6, Language: lang}); err != nil {
			t.Fatalf("put %s: %v", lang, err)
		}
	}
	if err := st.PutVaultSubtitle(VaultSubtitle{PeerKey: "chat:9", MsgID: 910, SeriesKey: "the-gift",
		Title: "The Gift", Season: 1, Episode: 7, Language: "ar"}); err != nil {
		t.Fatalf("put e7: %v", err)
	}
	n, err := st.SubtitledEpisodes("chat:9", "the-gift")
	if err != nil {
		t.Fatalf("count: %v", err)
	}
	if n != 2 {
		t.Fatalf("subtitled episodes = %d, want 2 (E6 in two languages is one episode)", n)
	}
	// Another channel's subtitles are not this one's.
	if other, _ := st.SubtitledEpisodes("chat:8", "the-gift"); other != 0 {
		t.Fatalf("another channel counted %d subtitled episodes", other)
	}
}
