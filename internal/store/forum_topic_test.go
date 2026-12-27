package store

import "testing"

// The forum-topic marker is a tri-state, and the states are ordered so a copy
// that says nothing cannot undo an answer another copy gave.
func TestForumTopicIsTriStateAndOnlyYesNamesATopic(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// A row nobody has told us about is unknown, not "not a topic", and it
	// names no topic even though a thread root is present.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ReplyToTop: 40}); err != nil {
		t.Fatal(err)
	}
	unknown, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if unknown.ForumTopic != ForumTopicUnknown {
		t.Fatalf("marker = %v, want unknown", unknown.ForumTopic)
	}
	if id, ok := unknown.TopicID(); ok || id != 0 {
		t.Fatalf("an unknown marker named topic %d (ok=%v), want no topic", id, ok)
	}

	// A header that said yes is the topic the thread root points at.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ReplyToTop: 40, ForumTopic: ForumTopicYes, EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	yes, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := yes.TopicID(); !ok || id != 40 {
		t.Fatalf("a yes marker named topic %d (ok=%v), want 40", id, ok)
	}

	// A later copy that carries no marker cannot turn a known yes back into
	// unknown: partial copies arrive without the header all the time.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	kept, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if kept.ForumTopic != ForumTopicYes {
		t.Fatalf("marker = %v after a copy with no header, want the known yes", kept.ForumTopic)
	}

	// A stale copy cannot change it either.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", EditTS: 100, ForumTopic: ForumTopicNo}); err != nil {
		t.Fatal(err)
	}
	stale, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if stale.ForumTopic != ForumTopicYes {
		t.Fatalf("marker = %v after a stale no, want the newer yes", stale.ForumTopic)
	}

	// No is its own answer, and it names no topic even with a thread root.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 71, SenderKey: "group:1", TS: 100,
		Text: "an ordinary comment", ReplyToTop: 40, ForumTopic: ForumTopicNo}); err != nil {
		t.Fatal(err)
	}
	no, err := st.GetMessage("group:1", 71)
	if err != nil {
		t.Fatal(err)
	}
	if no.ForumTopic != ForumTopicNo {
		t.Fatalf("marker = %v, want no", no.ForumTopic)
	}
	if id, ok := no.TopicID(); ok || id != 0 {
		t.Fatalf("a no marker named topic %d (ok=%v), want no topic", id, ok)
	}
}
