package store

import (
	"fmt"
	"testing"
)

func openTest(t *testing.T) *Store {
	t.Helper()
	st, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func putMessage(t *testing.T, st *Store, peerKey string, id int, text string) {
	t.Helper()
	err := st.UpsertMessage(Message{
		PeerKey: peerKey, MsgID: id, TS: int64(1700000000 + id), Text: text,
		SenderKey: "user:1",
	})
	if err != nil {
		t.Fatalf("upsert message %d: %v", id, err)
	}
}

// The chat pane reads top to bottom. A page of history therefore has to come
// back oldest first: the interface appends what it is given, so a newest-first
// page renders the conversation upside down.
func TestMessagesComeBackOldestFirst(t *testing.T) {
	st := openTest(t)
	for _, id := range []int{401, 402, 403, 404, 405, 406, 407, 408} {
		putMessage(t, st, "user:1", id, fmt.Sprintf("message %d", id))
	}

	msgs, err := st.Messages("user:1", 0, 50)
	if err != nil {
		t.Fatalf("messages: %v", err)
	}
	if len(msgs) != 8 {
		t.Fatalf("got %d messages, want 8", len(msgs))
	}
	for i := 1; i < len(msgs); i++ {
		if msgs[i].MsgID < msgs[i-1].MsgID {
			got := make([]int, len(msgs))
			for j, m := range msgs {
				got[j] = m.MsgID
			}
			t.Fatalf("messages are newest first, want oldest first: got %v", got)
		}
	}
}

// The interface pages backwards with the id of the first row it was given
// (app.js loadOlder: `before = state.messages[0].msg_id`). That rule only
// walks backwards through history if the first row is the oldest one on
// screen; otherwise every scroll up asks for the same window again.
func TestPagingBackwardsWithTheFirstRowAsCursor(t *testing.T) {
	st := openTest(t)
	for _, id := range []int{401, 402, 403, 404, 405, 406, 407, 408} {
		putMessage(t, st, "user:1", id, fmt.Sprintf("message %d", id))
	}

	page, err := st.Messages("user:1", 0, 3)
	if err != nil {
		t.Fatalf("first page: %v", err)
	}
	cursor := page[0].MsgID

	older, err := st.Messages("user:1", cursor, 3)
	if err != nil {
		t.Fatalf("second page: %v", err)
	}
	seen := map[int]bool{}
	for _, m := range page {
		seen[m.MsgID] = true
	}
	for _, m := range older {
		if seen[m.MsgID] {
			t.Fatalf("paging from cursor %d returned message %d again: the chat repeats history instead of loading older messages", cursor, m.MsgID)
		}
		if m.MsgID >= cursor {
			t.Fatalf("paging from cursor %d returned message %d, which is not older than the cursor", cursor, m.MsgID)
		}
	}
}

func TestMessagesAreScopedToTheirPeer(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 401, "mine")
	putMessage(t, st, "user:2", 402, "theirs")

	msgs, err := st.Messages("user:1", 0, 50)
	if err != nil {
		t.Fatalf("messages: %v", err)
	}
	if len(msgs) != 1 || msgs[0].Text != "mine" {
		t.Fatalf("got %d messages for user:1, want only its own", len(msgs))
	}
}

func TestSearchFindsCachedMessages(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 408, "Deploy is green and the build link is ready")
	putMessage(t, st, "user:2", 500, "unrelated chatter")

	hits, err := st.Search("deploy green", 40)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 1 {
		t.Fatalf("got %d hits, want 1", len(hits))
	}
	if hits[0].MsgID != 408 {
		t.Fatalf("hit = %d, want 408", hits[0].MsgID)
	}
}

// A search box takes whatever a person types, including quotes and dashes that
// are operators in FTS5. None of them may turn into an error toast.
func TestSearchAcceptsPunctuationOnlyInput(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 401, "hello there")

	for _, q := range []string{"", "   ", `"`, `*`, `-`, `'`, `NEAR(`, `a"b`, "!!!", "🔥"} {
		if _, err := st.Search(q, 10); err != nil {
			t.Fatalf("search %q failed: %v", q, err)
		}
	}
}

// The same message is cached again on every edit and every history fetch. The
// search index must keep one row for it, not one per write.
func TestReupsertDoesNotDuplicateSearchHits(t *testing.T) {
	st := openTest(t)
	for i := 0; i < 3; i++ {
		putMessage(t, st, "user:1", 401, "unique phrase here")
	}
	hits, err := st.Search("unique phrase", 40)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 1 {
		t.Fatalf("got %d hits after 3 writes of one message, want 1", len(hits))
	}
}

func TestDialogsListPinnedFirstThenNewest(t *testing.T) {
	st := openTest(t)
	rows := []Dialog{
		{PeerKey: "user:1", OrderTS: 100},
		{PeerKey: "user:2", OrderTS: 300},
		{PeerKey: "user:3", OrderTS: 200},
		{PeerKey: "user:4", OrderTS: 50, Pinned: true},
	}
	for _, d := range rows {
		if err := st.UpsertDialog(d); err != nil {
			t.Fatalf("upsert dialog: %v", err)
		}
	}
	got, err := st.Dialogs()
	if err != nil {
		t.Fatalf("dialogs: %v", err)
	}
	want := []string{"user:4", "user:2", "user:3", "user:1"}
	if len(got) != len(want) {
		t.Fatalf("got %d dialogs, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].PeerKey != want[i] {
			t.Fatalf("dialog %d = %s, want %s (order: pinned first, then newest first)", i, got[i].PeerKey, want[i])
		}
	}
}

func TestStoreReopensWithItsData(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/uno.db"
	st, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := st.UpsertPeer(Peer{Key: "user:1", Kind: KindUser, ID: 1, Title: "Amina"}); err != nil {
		t.Fatalf("upsert peer: %v", err)
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 7, Text: "kept"}); err != nil {
		t.Fatalf("upsert message: %v", err)
	}
	_ = st.Close()

	again, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer again.Close()
	if p, err := again.GetPeer("user:1"); err != nil || p.Title != "Amina" {
		t.Fatalf("peer after reopen = %+v, %v", p, err)
	}
	if msgs, err := again.Messages("user:1", 0, 10); err != nil || len(msgs) != 1 {
		t.Fatalf("messages after reopen = %d, %v", len(msgs), err)
	}
}

// Signing out must leave nothing behind: the next account signed in on this
// machine must not see the previous account's chats, and its messages must not
// stay on disk. Every account-scoped table goes, and the store still works.
func TestWipeAccountRemovesEverythingAboutTheAccount(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertPeer(Peer{Key: "user:1", Kind: KindUser, ID: 1, Title: "Karim El Yaagoubi"}); err != nil {
		t.Fatalf("upsert peer: %v", err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: "user:1", TopMessage: 1, OrderTS: 1700000001}); err != nil {
		t.Fatalf("upsert dialog: %v", err)
	}
	putMessage(t, st, "user:1", 1, "a private message from the first account")
	if err := st.SetMediaPath("m1", "/tmp/x.jpg", "image/jpeg", 10); err != nil {
		t.Fatalf("set media: %v", err)
	}
	if _, err := st.Search("private", 10); err != nil {
		t.Fatalf("search before wipe: %v", err)
	}

	if err := st.WipeAccount(); err != nil {
		t.Fatalf("wipe account: %v", err)
	}

	if peers, _ := st.Peers(); len(peers) != 0 {
		t.Fatalf("%d peers survived the wipe, want 0", len(peers))
	}
	if dialogs, _ := st.Dialogs(); len(dialogs) != 0 {
		t.Fatalf("%d dialogs survived the wipe, want 0", len(dialogs))
	}
	if msgs, _ := st.Messages("user:1", 0, 50); len(msgs) != 0 {
		t.Fatalf("%d messages survived the wipe, want 0", len(msgs))
	}
	if hits, _ := st.Search("private", 10); len(hits) != 0 {
		t.Fatalf("%d search hits survived the wipe, want 0", len(hits))
	}
	if _, ok := st.MediaPath("m1"); ok {
		t.Fatal("a media record survived the wipe")
	}
	// The cache still has to work for whoever signs in next.
	putMessage(t, st, "user:2", 1, "the second account's message")
	if msgs, _ := st.Messages("user:2", 0, 50); len(msgs) != 1 {
		t.Fatalf("after the wipe the store returned %d messages, want 1", len(msgs))
	}
}

func TestSearchPeerFiltersBeforeApplyingLimit(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 101, "sample amber")
	putMessage(t, st, "user:2", 102, "sample amber")
	hits, err := st.SearchPeer("amber", "user:1", 1)
	if err != nil || len(hits) != 1 || hits[0].PeerKey != "user:1" || hits[0].MsgID != 101 {
		t.Fatalf("scoped search: %+v, %v", hits, err)
	}
	all, err := st.Search("amber", 10)
	if err != nil || len(all) != 2 {
		t.Fatalf("global search: %+v, %v", all, err)
	}
}

func TestMessagesAroundIsBoundedAndRequiresAnExactPeerMatch(t *testing.T) {
	st := openTest(t)
	for _, id := range []int{10, 20, 30, 40, 50, 60, 70} {
		putMessage(t, st, "user:1", id, "cached context")
	}
	putMessage(t, st, "user:2", 39, "the other chat")
	putMessage(t, st, "user:2", 41, "not in the first chat")
	window, err := st.MessagesAround("user:1", 40, 2)
	want := []int{20, 30, 40, 50, 60}
	if err != nil || len(window) != len(want) {
		t.Fatalf("window: %+v, %v", window, err)
	}
	for i, m := range window {
		if m.MsgID != want[i] || m.PeerKey != "user:1" {
			t.Fatalf("row %d: %+v, want user:1/%d", i, m, want[i])
		}
	}
	missing, err := st.MessagesAround("user:1", 41, 2)
	if err != nil || len(missing) != 0 {
		t.Fatalf("absent target returned context: %+v, %v", missing, err)
	}
}

// A channel that only admits approved people has to stay marked as one across a
// restart, or the button offers a join the account will not get.
func TestPeerKeepsItsJoinRequestFlag(t *testing.T) {
	st := openTest(t)
	peer := Peer{Key: "channel:42", Kind: "channel", ID: 42, Title: "Approval only", JoinRequest: true}
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatalf("put peer: %v", err)
	}
	got, err := st.GetPeer(peer.Key)
	if err != nil {
		t.Fatalf("get peer: %v", err)
	}
	if !got.JoinRequest {
		t.Fatal("an approval-only channel came back as one that admits anyone")
	}
	// The owner flag has to survive the same round trip: a column that only
	// travels one way reads as "not the owner" after a restart, and the refusal
	// would fail open.
	peer.Creator = true
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatalf("put peer with creator: %v", err)
	}
	got, err = st.GetPeer(peer.Key)
	if err != nil {
		t.Fatalf("get peer with creator: %v", err)
	}
	if !got.Creator {
		t.Fatal("a group this account owns came back as one it does not")
	}
	peer.Creator = false
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatalf("clear creator: %v", err)
	}
	got, err = st.GetPeer(peer.Key)
	if err != nil {
		t.Fatalf("get peer after clearing creator: %v", err)
	}
	if got.Creator {
		t.Fatal("a group this account no longer owns stayed marked as owned")
	}
	peer.JoinRequest = false
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatalf("put peer again: %v", err)
	}
	got, err = st.GetPeer(peer.Key)
	if err != nil {
		t.Fatalf("get peer again: %v", err)
	}
	if got.JoinRequest {
		t.Fatal("a channel that now admits anyone stayed marked as approval only")
	}
}

// A forum message carries the topic it belongs to, and a later copy that says
// nothing about the topic cannot take it away: a dialog refresh or a bare
// update is not evidence that the message moved to General.
func TestMessageKeepsTheForumTopicItBelongsTo(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	original := Message{PeerKey: "channel:20", MsgID: 50, SenderKey: "channel:20", TS: 100,
		Text: "in a topic", ReplyToTop: 40}
	if err := st.UpsertMessage(original); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:20", 50)
	if err != nil {
		t.Fatal(err)
	}
	if got.ReplyToTop != 40 {
		t.Fatalf("ReplyToTop = %d, want the topic the message belongs to", got.ReplyToTop)
	}
	// A copy without the topic - a refresh that only carries the counters.
	if err := st.UpsertMessage(Message{PeerKey: "channel:20", MsgID: 50, SenderKey: "channel:20", TS: 100,
		Text: "in a topic", Views: 9}); err != nil {
		t.Fatal(err)
	}
	again, err := st.GetMessage("channel:20", 50)
	if err != nil {
		t.Fatal(err)
	}
	if again.ReplyToTop != 40 {
		t.Fatalf("ReplyToTop = %d after a copy without it, want it kept", again.ReplyToTop)
	}
	if again.Views != 9 {
		t.Fatalf("Views = %d, want the copy applied", again.Views)
	}
}

// The thread root is raw, so two states have to stay apart: a message that
// carries none (General, or a row written before the column existed) is 0, and
// nothing turns that 0 into a topic. A stale copy cannot move a root either.
func TestReplyToTopIsRawAndOnlyMovesForward(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	// A message with no thread root: 0, and it stays 0 - not the forum's General
	// topic, which has no id of its own either but means something else.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 60, SenderKey: "group:1", TS: 100, Text: "plain"}); err != nil {
		t.Fatal(err)
	}
	plain, err := st.GetMessage("group:1", 60)
	if err != nil {
		t.Fatal(err)
	}
	if plain.ReplyToTop != 0 {
		t.Fatalf("a message with no thread root = %d, want 0", plain.ReplyToTop)
	}
	// A later copy that names a root is the newer fact.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 60, SenderKey: "group:1", TS: 100,
		Text: "plain", EditTS: 200, ReplyToTop: 40}); err != nil {
		t.Fatal(err)
	}
	// A stale copy - an older edit timestamp - that names a different root is
	// not, so it cannot move the thread a message is in.
	if err := st.UpsertMessage(Message{PeerKey: "group:1", MsgID: 60, SenderKey: "group:1", TS: 100,
		Text: "plain", EditTS: 100, ReplyToTop: 99}); err != nil {
		t.Fatal(err)
	}
	moved, err := st.GetMessage("group:1", 60)
	if err != nil {
		t.Fatal(err)
	}
	if moved.ReplyToTop != 40 {
		t.Fatalf("thread root = %d after a stale copy naming 99, want the newer 40", moved.ReplyToTop)
	}
}
