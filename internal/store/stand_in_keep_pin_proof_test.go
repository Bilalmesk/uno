package store

import "testing"

func TestKeepTimedCopyClearsPinnedMessage(t *testing.T) {
	st := keepStore(t)
	const key = "user:8"
	const id = 938
	if err := st.UpsertDialog(Dialog{PeerKey: key, TopMessage: id}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: key, MsgID: id, TS: 100, Text: "DUMMY-TIMER", TTL: 15}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogPinnedMessage(key, id); err != nil {
		t.Fatal(err)
	}
	removed, err := st.UpsertMessageWithRemoval(Message{PeerKey: key, MsgID: id, TS: 100, Text: "DUMMY-TIMER", TTL: 15, Deleted: true, DeletedAt: 200})
	if err != nil || !removed {
		t.Fatalf("timed copy was not removed: %t %v", removed, err)
	}
	if _, err := st.GetMessage(key, id); err == nil {
		t.Fatal("timed copy survived")
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 {
		t.Fatalf("dialog missing: %+v %v", rows, err)
	}
	t.Logf("KEEP_TIMED_PIN remaining_pin=%d", rows[0].PinnedMessage)
	if rows[0].PinnedMessage != 0 {
		t.Fatal("KEEP_TIMED_PIN deleted row remains pinned")
	}
}
