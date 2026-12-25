package store

import (
	"database/sql"
	"errors"
	"testing"
)

// updateDeleteMessages carries account-wide user/basic-group IDs. Numeric
// collisions with channels are normal and must not clear the unrelated pin,
// even when the channel's message row was already evicted from this cache.
func TestCommonDeletePreservesIndependentChannelPins(t *testing.T) {
	st := openTest(t)
	fixtures := []struct {
		peer string
		pin  int
		body bool
		want int
	}{
		{"user:8", 1, true, 0},
		{"chat:9", 130, true, 0},
		{"user:10", 2, false, 0},
		{"user:11", 900, true, 900},
		{"channel:8", 1, true, 1},
		{"channel:9", 130, true, 130},
		{"channel:10", 2, false, 2},
	}
	for _, f := range fixtures {
		if err := st.UpsertDialog(Dialog{PeerKey: f.peer, TopMessage: f.pin, PinnedMessage: f.pin}); err != nil {
			t.Fatal(err)
		}
		if f.body {
			if err := st.UpsertMessage(Message{PeerKey: f.peer, MsgID: f.pin, TS: 10, Text: "synthetic pin collision"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	// Two chunks exercise the identical predicate on both SQL executions.
	ids := make([]int, 130)
	for i := range ids {
		ids[i] = i + 1
	}
	if err := st.DeleteCommonMessages(ids); err != nil {
		t.Fatal(err)
	}
	dialogs, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	pins := make(map[string]int, len(dialogs))
	for _, d := range dialogs {
		pins[d.PeerKey] = d.PinnedMessage
	}
	for _, f := range fixtures {
		if got, ok := pins[f.peer]; !ok || got != f.want {
			t.Errorf("PIN_SCOPE peer=%s got=%d want=%d present=%v", f.peer, got, f.want, ok)
		}
		if !f.body {
			continue
		}
		row, err := st.GetMessage(f.peer, f.pin)
		if f.want == 0 {
			if !errors.Is(err, sql.ErrNoRows) {
				t.Errorf("common deleted row remained: %s err=%v", f.peer, err)
			}
		} else if err != nil || row.Text != "synthetic pin collision" {
			t.Errorf("unrelated body lost: %s err=%v", f.peer, err)
		}
	}
	hits, err := st.Search("synthetic pin collision", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 3 {
		t.Fatalf("search should retain exactly two channel rows and one unrelated user row, got %d", len(hits))
	}
	for _, h := range hits {
		if h.PeerKey != "channel:8" && h.PeerKey != "channel:9" && h.PeerKey != "user:11" {
			t.Errorf("wrong search row survived: %s", h.PeerKey)
		}
	}
}
