package store

import (
	"path/filepath"
	"strings"
	"testing"
)

func pageBatchStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertPeer(Peer{Key: "channel:1", Kind: KindChannel, ID: 1}); err != nil {
		t.Fatal(err)
	}
	return st
}

// A page is written in one transaction, and the single-message rules still hold
// inside it: a copy that carries less than the row already has cannot blank its
// media, which is the rule that stops a history refresh from turning a photo
// back into a text message.
func TestAPageCannotTakeMediaBackwards(t *testing.T) {
	st := pageBatchStore(t)
	if err := st.UpsertMessage(Message{PeerKey: "channel:1", MsgID: 7, TS: 100,
		MediaKind: "photo", MediaJSON: `{"w":640,"h":480}`}); err != nil {
		t.Fatal(err)
	}
	epoch := st.CollectRefillEpoch()
	applied, err := st.ApplyRefillIfCurrent(epoch, func(write func(Message) error, flush func() error) error {
		if err := write(Message{PeerKey: "channel:1", MsgID: 7, TS: 100, Text: "a caption added later"}); err != nil {
			return err
		}
		return flush()
	})
	if err != nil || !applied {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	got, err := st.GetMessage("channel:1", 7)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaKind != "photo" || got.MediaJSON == "" {
		t.Fatalf("the page took the photo away: %+v", got)
	}
	if got.Text != "a caption added later" {
		t.Fatalf("the page did not add the text it carried: %q", got.Text)
	}
}

// A page that contains a message which must fail writes none of it, and the
// failure names the message. A page that half-landed would leave a gap the
// reader cannot tell from history that has not arrived.
func TestAPageWithOneBadMessageWritesNoneOfIt(t *testing.T) {
	st := pageBatchStore(t)
	if _, err := st.db.Exec(`CREATE TRIGGER refuse_999 BEFORE INSERT ON messages
		WHEN NEW.msg_id = 999 BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`); err != nil {
		t.Fatal(err)
	}
	epoch := st.CollectRefillEpoch()
	applied, err := st.ApplyRefillIfCurrent(epoch, func(write func(Message) error, flush func() error) error {
		for _, id := range []int{1, 2, 999, 4} {
			if err := write(Message{PeerKey: "channel:1", MsgID: id, TS: int64(100 + id), Text: "row"}); err != nil {
				return err
			}
		}
		return flush()
	})
	if err == nil {
		t.Fatal("a page with a message that cannot be written reported success")
	}
	if !strings.Contains(err.Error(), "999") {
		t.Fatalf("the failure has to name the message that caused it, got %v", err)
	}
	if !applied {
		t.Fatal("the page was rejected as stale rather than rolled back")
	}
	for _, id := range []int{1, 2, 4} {
		if _, err := st.GetMessage("channel:1", id); err == nil {
			t.Fatalf("message %d landed although its page failed", id)
		}
	}
}

// The same page without the bad message writes all of it, so the rollback above
// is the failure and not the page path refusing everything.
func TestAPageOfGoodMessagesWritesAllOfIt(t *testing.T) {
	st := pageBatchStore(t)
	epoch := st.CollectRefillEpoch()
	applied, err := st.ApplyRefillIfCurrent(epoch, func(write func(Message) error, flush func() error) error {
		for _, id := range []int{1, 2, 3, 4} {
			if err := write(Message{PeerKey: "channel:1", MsgID: id, TS: int64(100 + id), Text: "row"}); err != nil {
				return err
			}
		}
		return flush()
	})
	if err != nil || !applied {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	for _, id := range []int{1, 2, 3, 4} {
		if _, err := st.GetMessage("channel:1", id); err != nil {
			t.Fatalf("message %d did not land: %v", id, err)
		}
	}
}
