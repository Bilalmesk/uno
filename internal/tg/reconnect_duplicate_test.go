package tg

import (
	"path/filepath"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/config"
	"uno/internal/store"
)

// A message that arrived while the app was closed can reach the cache twice:
// once through the update difference, and once through the bounded re-fetch
// that runs after it. Both funnel into cacheMessage, so applying the same
// message twice has to leave one row and one search entry, not two of either.
func TestTheSameMessageAppliedTwiceLeavesOneRow(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, nil)
	const peer = "user:1"
	msg := &tg.Message{ID: 9, Date: 1700000000, Message: "reconnectthyme arrived while closed"}

	// First the difference, then the re-fetch, both with the message Telegram
	// hands back for that id.
	m.cacheMessage(peer, msg)
	m.cacheMessage(peer, msg)

	cached, err := st.Messages(peer, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(cached) != 1 {
		t.Fatalf("the same message applied twice left %d rows, want 1", len(cached))
	}
	if cached[0].MsgID != msg.ID || cached[0].Text != msg.Message {
		t.Fatalf("the stored row is not the message: %+v", cached[0])
	}
	hits, err := st.Search("reconnectthyme", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 {
		t.Fatalf("the same message applied twice left %d search row(s), want 1", len(hits))
	}
	if hits[0].MsgID != msg.ID {
		t.Fatalf("the search row names message %d, want %d", hits[0].MsgID, msg.ID)
	}
}

// A re-fetch does not only repeat a message, it can bring an older copy of one
// that was edited while the app was closed. The newer copy must survive both
// orders, or a catch-up can roll an edit back.
//
// Two copies with different text and no edit date at all cannot be ordered by
// the client, and the protocol does not produce them: an edit carries its date.
// With equal edit dates the incoming text wins, so the worst case there is
// last-writer-wins, not a broken row.
func TestAnOlderCopyCannotRollBackANewerEdit(t *testing.T) {
	for _, tc := range []struct {
		name          string
		first, second *tg.Message
	}{
		{"newer then older with an edit date", &tg.Message{ID: 11, Date: 1700000000, EditDate: 1700000200, Message: "editedtext"},
			&tg.Message{ID: 11, Date: 1700000000, EditDate: 1700000100, Message: "beforeedit"}},
		{"newer then an unedited copy", &tg.Message{ID: 11, Date: 1700000000, EditDate: 1700000200, Message: "editedtext"},
			&tg.Message{ID: 11, Date: 1700000000, Message: "beforeedit"}},
		{"older then newer", &tg.Message{ID: 11, Date: 1700000000, EditDate: 1700000100, Message: "beforeedit"},
			&tg.Message{ID: 11, Date: 1700000000, EditDate: 1700000200, Message: "editedtext"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			st, err := store.Open(filepath.Join(dir, "state.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			m := New(dir, config.Config{}, st, nil)
			const peer = "user:2"
			m.cacheMessage(peer, tc.first)
			m.cacheMessage(peer, tc.second)
			cached, err := st.Messages(peer, 0, 50)
			if err != nil {
				t.Fatal(err)
			}
			if len(cached) != 1 {
				t.Fatalf("two copies of one message left %d rows, want 1", len(cached))
			}
			if cached[0].Text != "editedtext" {
				t.Fatalf("the older copy won: the cache holds %q, want %q", cached[0].Text, "editedtext")
			}
			hits, err := st.Search("beforeedit", 10)
			if err != nil {
				t.Fatal(err)
			}
			if len(hits) != 0 {
				t.Fatalf("the replaced text is still searchable: %d hit(s)", len(hits))
			}
			// Zero hits for the replaced text is also what a lost index row
			// looks like, so the surviving text has to be found again, by the
			// right message.
			found, err := st.Search("editedtext", 10)
			if err != nil {
				t.Fatal(err)
			}
			if len(found) != 1 || found[0].MsgID != 11 {
				t.Fatalf("the surviving text is not searchable as message 11: %+v", found)
			}
		})
	}
}
