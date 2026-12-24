package store

import "testing"

func keepStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	// The edit switch is on, which is the state a version is kept in.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	return st
}

func put(t *testing.T, st *Store, m Message) {
	t.Helper()
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
}

// A message the other side deleted stays in the store, marked, with its text.
func TestMarkDeletedKeepsTheMessage(t *testing.T) {
	st := keepStore(t)
	put(t, st, Message{PeerKey: "user:1", MsgID: 7, SenderKey: "user:1", TS: 100, Text: "sent then deleted"})

	kept, err := st.MarkDeleted("user:1", 7, 200)
	if err != nil {
		t.Fatal(err)
	}
	if !kept {
		t.Fatal("the message was not kept")
	}
	m, err := st.GetMessage("user:1", 7)
	if err != nil {
		t.Fatalf("the row is gone: %v", err)
	}
	if !m.Deleted || m.DeletedAt != 200 {
		t.Fatalf("deleted = %v at %d, want true at 200", m.Deleted, m.DeletedAt)
	}
	if m.Text != "sent then deleted" {
		t.Fatalf("text = %q, want the original", m.Text)
	}
	// It is still on the screen it belongs to.
	list, err := st.Messages("user:1", 0, 10)
	if err != nil || len(list) != 1 || !list[0].Deleted {
		t.Fatalf("messages = %+v, %v", list, err)
	}
}

// A self-destructing message is never kept, whatever the setting says: the
// timer is the other person's choice and section 1.4 forbids defeating it.
func TestMarkDeletedNeverKeepsASelfDestructingMessage(t *testing.T) {
	st := keepStore(t)
	put(t, st, Message{PeerKey: "user:1", MsgID: 8, TS: 100, Text: "this one burns", TTL: 30})

	kept, err := st.MarkDeleted("user:1", 8, 200)
	if err != nil {
		t.Fatal(err)
	}
	if kept {
		t.Fatal("a message with a TTL was kept")
	}
	if _, err := st.GetMessage("user:1", 8); err == nil {
		t.Fatal("the row is still there")
	}
}

func TestMarkDeletedIgnoresAMessageItDoesNotHave(t *testing.T) {
	st := keepStore(t)
	kept, err := st.MarkDeleted("user:1", 9, 200)
	if err != nil || kept {
		t.Fatalf("kept = %v, err = %v, want false and no error", kept, err)
	}
}

// The text before an edit is kept, so the version the server replaced is still
// readable.
func TestAnAcceptedEditKeepsTheWordingItReplaced(t *testing.T) {
	st := keepStore(t)
	put(t, st, Message{PeerKey: "user:1", MsgID: 10, TS: 100, Text: "first wording", Noforwards: ProtectionAllowed})
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 10, TS: 100, Text: "second wording", EditTS: 150, Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	m, err := st.GetMessage("user:1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if m.Text != "second wording" || m.PrevText != "first wording" || m.PrevTS != 0 {
		t.Fatalf("text %q, prev %q at %d", m.Text, m.PrevText, m.PrevTS)
	}
	if got := m.Versions(); len(got) != 2 || got[0].Text != "first wording" {
		t.Fatalf("versions %+v", got)
	}
}

// A delete in a private chat names no chat, so the id has to be found again.
func TestPeersForMessageFindsTheChatAndReportsAmbiguity(t *testing.T) {
	st := keepStore(t)
	put(t, st, Message{PeerKey: "user:1", MsgID: 5, TS: 1, Text: "a"})
	put(t, st, Message{PeerKey: "user:2", MsgID: 5, TS: 1, Text: "b"})
	put(t, st, Message{PeerKey: "channel:9", MsgID: 5, TS: 1, Text: "independent sequence"})
	peers, err := st.PeersForMessage(5)
	if err != nil {
		t.Fatal(err)
	}
	if len(peers) != 2 {
		t.Fatalf("peers = %v, want both chats so the caller sees it cannot attribute the delete", peers)
	}
	if got, _ := st.PeersForMessage(404); len(got) != 0 {
		t.Fatalf("peers for an unknown id = %v, want none", got)
	}
}
