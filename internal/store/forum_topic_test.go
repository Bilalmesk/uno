package store

import "testing"

// The forum-topic marker and the root it names are one observation. The states
// are ordered so a copy that says nothing cannot undo an answer another copy
// gave, and so a marker can never be read with a root from a different copy.
func TestForumTopicIsTriStateAndOnlyYesNamesATopic(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// A row nobody has told us about is unknown, not "not a topic", and it
	// names no topic even though a raw thread root is present.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ReplyToTop: 40}); err != nil {
		t.Fatal(err)
	}
	unknown, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if unknown.ForumTopic != ForumTopicUnknown || unknown.ForumTopicRoot != 0 {
		t.Fatalf("marker = %v root = %d, want unknown and no root", unknown.ForumTopic, unknown.ForumTopicRoot)
	}
	if id, ok := unknown.TopicID(); ok || id != 0 {
		t.Fatalf("an unknown marker named topic %d (ok=%v), want no topic", id, ok)
	}

	// A header that said yes names the topic it came with.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ReplyToTop: 40, ForumTopic: ForumTopicYes, ForumTopicRoot: 40, EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	yes, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := yes.TopicID(); !ok || id != 40 {
		t.Fatalf("a yes marker named topic %d (ok=%v), want 40", id, ok)
	}

	// A later copy that carries no header cannot turn a known yes back into
	// unknown, and cannot leave a root behind that no marker came with.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	kept, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if kept.ForumTopic != ForumTopicYes || kept.ForumTopicRoot != 40 {
		t.Fatalf("marker = %v root = %d after a copy with no header, want the known yes and 40",
			kept.ForumTopic, kept.ForumTopicRoot)
	}

	// The newest known answer wins, in both directions: a later no replaces an
	// earlier yes, and it takes its root with it.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ForumTopic: ForumTopicNo, EditTS: 300}); err != nil {
		t.Fatal(err)
	}
	no, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if no.ForumTopic != ForumTopicNo || no.ForumTopicRoot != 0 {
		t.Fatalf("marker = %v root = %d after a later no, want no and no root", no.ForumTopic, no.ForumTopicRoot)
	}
	if id, ok := no.TopicID(); ok || id != 0 {
		t.Fatalf("a no marker named topic %d (ok=%v), want no topic", id, ok)
	}

	// And a later yes replaces that no, with its own root.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 70, SenderKey: "group:1", TS: 100,
		Text: "in a thread", ForumTopic: ForumTopicYes, ForumTopicRoot: 41, EditTS: 400}); err != nil {
		t.Fatal(err)
	}
	back, err := st.GetMessage("group:1", 70)
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := back.TopicID(); !ok || id != 41 {
		t.Fatalf("a later yes named topic %d (ok=%v), want 41", id, ok)
	}
}

// Two copies at the same revision can disagree, and the second one is not a
// newer observation: whatever it says, the pair stays one pair.
func TestForumTopicPairStaysTogetherAtTheSameRevision(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 72, SenderKey: "group:1", TS: 100,
		Text: "post", ForumTopic: ForumTopicYes, ForumTopicRoot: 40, EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	// Same revision, a different root and no marker change: the root may not
	// move on its own, because no marker came with it.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 72, SenderKey: "group:1", TS: 100,
		Text: "post", ForumTopicRoot: 99, EditTS: 200}); err != nil {
		t.Fatal(err)
	}
	m, err := st.GetMessage("group:1", 72)
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := m.TopicID(); !ok || id != 40 {
		t.Fatalf("topic = %d (ok=%v) after a root with no marker, want the observed 40", id, ok)
	}
}

// A row written before the column existed is unknown, not "not a topic", and
// the migration must not invent an answer for it.
func TestForumTopicMigrationLeavesOldRowsUnknown(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/old.db"
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate the pre-column row: the column exists with its default and the
	// message was written without a header.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 73, SenderKey: "group:1", TS: 100,
		Text: "old", ReplyToTop: 40}); err != nil {
		t.Fatal(err)
	}
	st.Close()

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	m, err := reopened.GetMessage("group:1", 73)
	if err != nil {
		t.Fatal(err)
	}
	if m.ForumTopic != ForumTopicUnknown {
		t.Fatalf("marker = %v for a row with no header, want unknown", m.ForumTopic)
	}
	if id, ok := m.TopicID(); ok || id != 0 {
		t.Fatalf("an old row named topic %d (ok=%v), want no topic", id, ok)
	}
}
