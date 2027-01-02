package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type fakeTopicReadRPC struct {
	calls []*tg.MessagesReadDiscussionRequest
	ok    bool
	err   error
}

func (f *fakeTopicReadRPC) MessagesReadDiscussion(_ context.Context, req *tg.MessagesReadDiscussionRequest) (bool, error) {
	f.calls = append(f.calls, req)
	return f.ok, f.err
}

// A topic's read is the thread's own read: messages.readDiscussion carries the
// topic's root as msg_id and the read position as read_max_id. The chat's read
// is a different call and is never made from a topic view, because it has no
// thread in it and marks the whole forum read.
func TestReadTopicHistorySendsTheThreadsOwnRead(t *testing.T) {
	peer := &tg.InputPeerChannel{ChannelID: 20, AccessHash: 120}
	api := &fakeTopicReadRPC{ok: true}
	if err := readTopicHistory(t.Context(), api, peer, 77, 470); err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 1 {
		t.Fatalf("calls = %d, want 1", len(api.calls))
	}
	got := api.calls[0]
	if got.MsgID != 77 || got.ReadMaxID != 470 || got.Peer != peer {
		t.Fatalf("request = %+v", got)
	}
}

// A topic id and a read position are both required, and neither may be a value
// Telegram cannot carry: the root names the thread, so guessing one would move
// a conversation the reader never opened.
func TestReadTopicHistoryRefusesAMissingID(t *testing.T) {
	peer := &tg.InputPeerChannel{ChannelID: 20, AccessHash: 120}
	for _, tc := range []struct{ root, maxID int }{
		{0, 470}, {1, 470}, {-1, 470}, {1 << 31, 470}, {77, 0}, {77, -5}, {77, 1 << 31},
	} {
		api := &fakeTopicReadRPC{ok: true}
		if err := readTopicHistory(t.Context(), api, peer, tc.root, tc.maxID); err == nil {
			t.Fatalf("root=%d max=%d was accepted", tc.root, tc.maxID)
		}
		if len(api.calls) != 0 {
			t.Fatalf("root=%d max=%d reached Telegram", tc.root, tc.maxID)
		}
	}
}

// A refusal is not a read: Telegram answering false means the topic is still
// unread, and the caller has to hear that rather than treat it as done.
func TestReadTopicHistoryReportsARefusal(t *testing.T) {
	peer := &tg.InputPeerChannel{ChannelID: 20, AccessHash: 120}
	if err := readTopicHistory(t.Context(), &fakeTopicReadRPC{ok: false}, peer, 77, 470); err == nil {
		t.Fatal("a refusal was reported as a read")
	}
}

// The update that used to be dropped: another device read a topic. It names the
// thread in TopMsgID, so the chat's own marker must not move - the badge the
// server holds for the other topics is not this update's business - and the page
// has to be told which topic moved, or a correct acknowledgement repaints
// nothing.
func TestATopicReadFromAnotherDeviceIsApplied(t *testing.T) {
	m := forumManager(t)
	// SetDialogReadInbox updates a row and does not create one, so the chat has
	// to exist before the read is applied - otherwise this test asserts that a
	// marker it never set did not move, which passes for the wrong reason and
	// failed here for the right one.
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: "channel:20", TopMessage: 900, ReadInbox: 400, OrderTS: 10}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetDialogReadInbox("channel:20", 400, 5); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()

	if err := m.applyTopicReadInbox(&tg.UpdateReadHistoryInbox{
		Peer: &tg.PeerChannel{ChannelID: 20}, TopMsgID: 77, MaxID: 470, StillUnreadCount: 0,
	}); err != nil {
		t.Fatal(err)
	}
	var got Event
	select {
	case got = <-events:
	default:
		t.Fatal("a topic read was applied without telling the page")
	}
	if got.Type != "topic_read" {
		t.Fatalf("event type = %q", got.Type)
	}
	data, ok := got.Data.(map[string]any)
	if !ok {
		t.Fatalf("event data is %T, not a map", got.Data)
	}
	if data["peer_key"] != "channel:20" || data["topic"] != 77 || data["read_inbox"] != 470 || data["unread"] != 0 {
		t.Fatalf("event = %+v", data)
	}
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.folderUpdateHandlers()
	if err := d.Handle(t.Context(), &tg.UpdateShort{Update: &tg.UpdateReadChannelDiscussionInbox{
		ChannelID: 20, TopMsgID: 77, ReadMaxID: 480,
	}}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		data, ok := ev.Data.(map[string]any)
		if !ok || ev.Type != "topic_read" || data["peer_key"] != "channel:20" || data["topic"] != 77 || data["read_inbox"] != 480 {
			t.Fatalf("discussion event = %+v", ev)
		}
	default:
		t.Fatal("missing channel discussion read event")
	}
	// The chat's own read marker is not what changed, so it must be where it was.
	if read, _, top, found, err := m.st.DialogReadCursors(t.Context(), "channel:20"); err != nil || !found || read != 400 || top == 0 {
		t.Fatalf("chat read marker moved: read=%d top=%d found=%v err=%v", read, top, found, err)
	}
}

// An update with no thread in it is not a topic read, and the apply path says so
// rather than publishing an empty topic.
func TestATopicReadWithoutAThreadIsNotApplied(t *testing.T) {
	m := forumManager(t)
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	if err := m.applyTopicReadInbox(&tg.UpdateReadHistoryInbox{
		Peer: &tg.PeerChannel{ChannelID: 20}, MaxID: 470, StillUnreadCount: 0,
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		t.Fatalf("published %+v for an update with no topic", ev)
	default:
	}
}

func TestTopicHiddenReadStaysLocal(t *testing.T) {
	m := forumManager(t)
	if err := m.SetGhost(t.Context(), GhostSettings{HideRead: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.MarkReadTopic(t.Context(), "channel:20", 77, 470); err != nil {
		t.Fatalf("hidden topic read required a connection: %v", err)
	}
}
