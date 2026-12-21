package store

import (
	"path/filepath"
	"testing"
)

// The order a message's media can arrive in must not matter: a row that has the
// picture keeps it, whichever copy lands second. That is the defect that made a
// photo collapse into a card after it had already been drawn.
func TestMediaSurvivesALaterStrippedCopy(t *testing.T) {
	const complete = `{"kind":"photo","photo_id":7,"file_ref":"AAAA","w":1200,"h":900}`
	const stripped = `{"kind":"photo","missing":true}`

	for _, tc := range []struct {
		name  string
		order []string
		want  string
	}{
		{"complete then stripped keeps the picture", []string{complete, stripped}, complete},
		{"stripped then complete ends with the picture", []string{stripped, complete}, complete},
		{"stripped twice stays stripped", []string{stripped, stripped}, stripped},
		{"an empty copy says nothing and keeps the picture", []string{complete, ""}, complete},
		{"a second complete copy replaces the first", []string{complete, `{"kind":"photo","photo_id":8,"w":10,"h":10}`},
			`{"kind":"photo","photo_id":8,"w":10,"h":10}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = st.Close() }()
			for _, media := range tc.order {
				kind := "photo"
				if media == "" {
					kind = ""
				}
				if err := st.UpsertMessage(Message{PeerKey: "channel:1", MsgID: 10, SenderKey: "channel:1", MediaKind: kind, MediaJSON: media}); err != nil {
					t.Fatal(err)
				}
			}
			msgs, err := st.MessagesAround("channel:1", 10, 5)
			if err != nil || len(msgs) != 1 {
				t.Fatalf("read back: %d messages, %v", len(msgs), err)
			}
			if msgs[0].MediaJSON != tc.want {
				t.Fatalf("media after %v is %q, want %q", tc.order, msgs[0].MediaJSON, tc.want)
			}
		})
	}
}

// The rank is the rule, so it is tested as a rule: every kind a copy can carry
// ranks above every copy that says its file is gone.
func TestMediaRank(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want int
	}{
		{"", 0},
		{"{}", 0},
		{"not json", 0},
		{`{"kind":"photo","missing":true}`, 1},
		{`{"kind":"file","missing":true}`, 1},
		{`{"kind":"photo","photo_id":7}`, 2},
		{`{"kind":"video","mime":"video/mp4"}`, 2},
		{`{"kind":"sticker"}`, 2},
	} {
		if got := mediaRank(tc.raw); got != tc.want {
			t.Fatalf("mediaRank(%q) = %d, want %d", tc.raw, got, tc.want)
		}
	}
}
