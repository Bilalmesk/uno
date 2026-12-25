package store

import (
	"database/sql"
	"errors"
	"testing"
)

func TestLateMediaTimerRemovesKeptRowAndFencesStaleRefill(t *testing.T) {
	st := keepStore(t)
	const peer, other, id = "user:19", "user:20", 1006
	plain := Message{PeerKey: peer, MsgID: id, TS: 100, Text: "fixturethyme"}
	put(t, st, plain)
	if kept, err := st.MarkDeleted(peer, id, 200); err != nil || !kept {
		t.Fatalf("kept=%v err=%v", kept, err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: peer, TopMessage: id, PinnedMessage: id}); err != nil {
		t.Fatal(err)
	}
	// A plain partial update does not remove an ordinary kept message.
	if removed, err := st.UpsertMessageWithRemoval(plain); err != nil || removed {
		t.Fatalf("ordinary kept update removed=%v err=%v", removed, err)
	}
	if got, err := st.GetMessage(peer, id); err != nil || !got.Deleted || got.DeletedAt != 200 {
		t.Fatalf("ordinary kept row=%+v err=%v", got, err)
	}
	epoch := st.CollectRefillEpoch()
	timed := plain
	timed.TTL = 15 // Later ordinary server copy, without a deletion flag.
	if removed, err := st.UpsertMessageWithRemoval(timed); err != nil || !removed {
		t.Fatalf("late media TTL removed=%v err=%v", removed, err)
	}
	// Stale history cannot restore the same peer/id; an unrelated peer with
	// the same id remains eligible.
	neighbor := plain
	neighbor.PeerKey = other
	if applied, err := st.ApplyRefillIfCurrent(epoch, func(write func(Message) error) error {
		if err := write(plain); err != nil {
			return err
		}
		return write(neighbor)
	}); err != nil || !applied {
		t.Fatalf("refill applied=%v err=%v", applied, err)
	}
	if _, err := st.GetMessage(peer, id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("timed row present or query failed: %v", err)
	}
	if got, err := st.GetMessage(other, id); err != nil || got.PeerKey != other {
		t.Fatalf("unrelated row=%+v err=%v", got, err)
	}
	var indexed, pinned int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM messages_fts WHERE peer_key=? AND msg_id=?`, peer, id).Scan(&indexed); err != nil || indexed != 0 {
		t.Fatalf("timed search index=%d err=%v", indexed, err)
	}
	if err := st.db.QueryRow(`SELECT pinned_message FROM dialogs WHERE peer_key=?`, peer).Scan(&pinned); err != nil || pinned != 0 {
		t.Fatalf("timed pin=%d err=%v", pinned, err)
	}
}

func TestSameRefillLearnsMediaTimerThenRejectsDuplicate(t *testing.T) {
	st := keepStore(t)
	const peer, id = "user:19", 1007
	plain := Message{PeerKey: peer, MsgID: id, TS: 100, Text: "fixturethyme"}
	put(t, st, plain)
	if kept, err := st.MarkDeleted(peer, id, 200); err != nil || !kept {
		t.Fatalf("kept=%v err=%v", kept, err)
	}
	timed := plain
	timed.TTL = 12
	if applied, err := st.ApplyRefillIfCurrent(st.CollectRefillEpoch(), func(write func(Message) error) error {
		if err := write(timed); err != nil {
			return err
		}
		return write(plain)
	}); err != nil || !applied {
		t.Fatalf("refill applied=%v err=%v", applied, err)
	}
	if _, err := st.GetMessage(peer, id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("duplicate restored the timed row: %v", err)
	}
	// Timing information alone must not remove a fresh, non-deleted message.
	timed.MsgID++
	if removed, err := st.UpsertMessageWithRemoval(timed); err != nil || removed {
		t.Fatalf("ordinary live timed message removed=%v err=%v", removed, err)
	}
	if got, err := st.GetMessage(peer, timed.MsgID); err != nil || got.TTL != 12 || got.Deleted {
		t.Fatalf("live timed row=%+v err=%v", got, err)
	}
}
