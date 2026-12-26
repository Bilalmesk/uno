package tg

import (
	"context"
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

type fakeDiscussionRPC struct {
	reply *wire.MessagesDiscussionMessage
	err   error
	calls []*wire.MessagesGetDiscussionMessageRequest
}

func (f *fakeDiscussionRPC) MessagesGetDiscussionMessage(_ context.Context, req *wire.MessagesGetDiscussionMessageRequest) (*wire.MessagesDiscussionMessage, error) {
	f.calls = append(f.calls, req)
	return f.reply, f.err
}

// discussionManager is a manager with a cached channel and no session, so the
// resolution can be driven from a fake reply.
func discussionManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:10", Kind: store.KindChannel, ID: 10, AccessHash: 110, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	return m
}

func live() func() bool { return func() bool { return true } }

// A post with comments lands on the discussion's own copy of it, which carries
// a different id from the post, and the discussion chat is cached on the way so
// the history can read it.
func TestDiscussionResolvesAPostToItsCopy(t *testing.T) {
	m := discussionManager(t)
	api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
		Messages: []wire.MessageClass{&wire.Message{ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}},
		Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true, Title: "News chat"}},
	}}
	target, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
	if err != nil {
		t.Fatal(err)
	}
	if target.PeerKey != "channel:99" || target.MsgID != 555 {
		t.Fatalf("target = %+v, want the discussion copy channel:99/555", target)
	}
	if len(api.calls) != 1 || api.calls[0].MsgID != 17 {
		t.Fatalf("calls = %d, want one for message 17", len(api.calls))
	}
	// The discussion has to exist in the peer cache for the history to read it.
	peer, err := m.st.GetPeer("channel:99")
	if err != nil || peer.AccessHash != 42 || !peer.Group {
		t.Fatalf("discussion chat not cached: %+v, %v", peer, err)
	}
}

// The channel-to-discussion mapping survives the call, so a later post in the
// same channel lands on the discussion without the reply having to name it.
func TestDiscussionRemembersTheChannelsDiscussion(t *testing.T) {
	m := discussionManager(t)
	api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
		Messages: []wire.MessageClass{&wire.Message{ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}},
		Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true, Title: "News chat"}},
	}}
	if _, err := m.discussion(context.Background(), api, live(), "channel:10", 17); err != nil {
		t.Fatal(err)
	}
	if got, ok := m.knownDiscussion("channel:10"); !ok || got != "channel:99" {
		t.Fatalf("mapping not kept: %q, %v", got, ok)
	}

	// A second post whose reply names only the channel itself still lands on
	// the discussion the channel is known to have.
	api.reply = &wire.MessagesDiscussionMessage{
		Messages: []wire.MessageClass{&wire.Message{ID: 556, PeerID: &wire.PeerChannel{ChannelID: 10}}},
	}
	target, err := m.discussion(context.Background(), api, live(), "channel:10", 18)
	if err != nil {
		t.Fatal(err)
	}
	if target.PeerKey != "channel:99" || target.MsgID != 556 {
		t.Fatalf("second post target = %+v, want channel:99/556", target)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want one per post", len(api.calls))
	}
}

// Each refusal is its own answer: the page shows the sentence as it stands
// instead of a failure it has to interpret.
func TestDiscussionAnswersRefusalsInWords(t *testing.T) {
	cases := []struct {
		name string
		api  *fakeDiscussionRPC
		want error
	}{
		{"no linked chat", &fakeDiscussionRPC{err: tgerr.New(400, "CHANNEL_INVALID")}, ErrNoDiscussion},
		{"post gone", &fakeDiscussionRPC{err: tgerr.New(400, "MSG_ID_INVALID")}, ErrNoDiscussion},
		{"banned", &fakeDiscussionRPC{err: tgerr.New(403, "CHANNEL_PRIVATE")}, ErrDiscussionBanned},
		{"comments closed", &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{}}, ErrCommentsClosed},
	}
	for _, c := range cases {
		m := discussionManager(t)
		target, err := m.discussion(context.Background(), c.api, live(), "channel:10", 17)
		if !errors.Is(err, c.want) {
			t.Fatalf("%s: err = %v, want %v", c.name, err, c.want)
		}
		if target != (DiscussionTarget{}) {
			t.Fatalf("%s: returned a target with the refusal: %+v", c.name, target)
		}
	}
}

// A stale session answers the same way the other message actions do, so the
// page does not have to learn a second vocabulary for it.
func TestDiscussionNeedsTheSameSessionItStartedWith(t *testing.T) {
	m := discussionManager(t)
	api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{}}
	_, err := m.discussion(context.Background(), api, func() bool { return false }, "channel:10", 17)
	if !errors.Is(err, ErrMessageActionStale) {
		t.Fatalf("err = %v, want a stale-session answer", err)
	}
	if len(api.calls) != 0 {
		t.Fatalf("called Telegram for a stale session: %d calls", len(api.calls))
	}
}
