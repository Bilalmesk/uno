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
