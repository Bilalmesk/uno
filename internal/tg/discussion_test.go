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
		Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}},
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

// The landing is the last row of the reply: Telegram lists the thread
// newest-first and ends it with the post's own auto-forwarded copy. Taking the
// first row would open the comments at the newest reply.
func TestDiscussionLandsOnTheThreadRoot(t *testing.T) {
	m := discussionManager(t)
	api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
		Messages: []wire.MessageClass{
			&wire.Message{ID: 7003, PeerID: &wire.PeerChannel{ChannelID: 99}},
			&wire.Message{ID: 7002, PeerID: &wire.PeerChannel{ChannelID: 99}},
			&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 7001, PeerID: &wire.PeerChannel{ChannelID: 99}},
		},
		Chats: []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true, Title: "News chat"}},
	}}
	target, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
	if err != nil {
		t.Fatal(err)
	}
	if target.PeerKey != "channel:99" || target.MsgID != 7001 {
		t.Fatalf("target = %+v, want the root 7001, not a reply", target)
	}
}

// A root in a chat the reply did not carry, in the post's own chat, or no root
// at all is nothing to open - never another row's destination.
func TestDiscussionRejectsARootItCannotTrust(t *testing.T) {
	cases := []struct {
		name  string
		reply *wire.MessagesDiscussionMessage
	}{
		{"root in a chat the reply did not carry", &wire.MessagesDiscussionMessage{
			Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 7001, PeerID: &wire.PeerChannel{ChannelID: 77}}},
			Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
		}},
		{"root in the post's own chat", &wire.MessagesDiscussionMessage{
			Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 7001, PeerID: &wire.PeerChannel{ChannelID: 10}}},
			Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
		}},
		{"the last row is not a message", &wire.MessagesDiscussionMessage{
			Messages: []wire.MessageClass{&wire.MessageEmpty{ID: 7001}},
			Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
		}},
		{"no rows at all", &wire.MessagesDiscussionMessage{
			Chats: []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
		}},
		{"a reply that carried no chats", &wire.MessagesDiscussionMessage{
			Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 7001, PeerID: &wire.PeerChannel{ChannelID: 99}}},
		}},
		{"a root in a user's chat", &wire.MessagesDiscussionMessage{
			Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 7001, PeerID: &wire.PeerUser{UserID: 5}}},
		}},
	}
	for _, c := range cases {
		m := discussionManager(t)
		target, err := m.discussion(context.Background(), &fakeDiscussionRPC{reply: c.reply}, live(), "channel:10", 17)
		if !errors.Is(err, ErrCommentsClosed) {
			t.Fatalf("%s: err = %v, want comments closed", c.name, err)
		}
		if target != (DiscussionTarget{}) {
			t.Fatalf("%s: returned a target anyway: %+v", c.name, target)
		}
	}
}

// A reply that arrives after the session moved on is not used at all: no chat
// is absorbed into this account's cache and no target is built from it.
func TestDiscussionDropsAReplyFromARetiredSession(t *testing.T) {
	m := discussionManager(t)
	calls := 0
	current := func() bool {
		calls++
		return calls < 3 // true up to the call, false once its reply is back
	}
	api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
		Messages: []wire.MessageClass{&wire.Message{FromID: &wire.PeerChannel{ChannelID: 10}, ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}},
		Chats:    []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
	}}
	if _, err := m.discussion(context.Background(), api, current, "channel:10", 17); !errors.Is(err, ErrMessageActionStale) {
		t.Fatalf("err = %v, want a stale-session answer", err)
	}
	if _, err := m.st.GetPeer("channel:99"); err == nil {
		t.Fatalf("a retired reply's chat was absorbed into this session")
	}
}

// A reply with no body at all is nothing to open, not a crash.
func TestDiscussionHandlesAnEmptyReply(t *testing.T) {
	m := discussionManager(t)
	api := &fakeDiscussionRPC{reply: nil}
	if _, err := m.discussion(context.Background(), api, live(), "channel:10", 17); !errors.Is(err, ErrCommentsClosed) {
		t.Fatalf("err = %v, want comments closed", err)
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

func TestDiscussionAdmitsOnlyNamedSupergroupAndSourcePost(t *testing.T) {
	source := &wire.PeerChannel{ChannelID: 10}
	other := &wire.PeerChannel{ChannelID: 11}
	group := &wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}
	for _, tc := range []struct {
		name    string
		from    wire.PeerClass
		chat    wire.ChatClass
		header  bool
		hasPost bool
		post    int
		want    bool
	}{
		{"matching origin without optional header", source, group, false, false, 0, true},
		{"matching origin without optional post", source, group, true, false, 0, true},
		{"matching origin and explicit post", source, group, true, true, 17, true},
		{"other source channel", other, group, true, true, 17, false},
		{"missing source", nil, group, false, false, 0, false},
		{"user sharing the channel's numeric ID", &wire.PeerUser{UserID: 10}, group, false, false, 0, false},
		{"explicit other post", source, group, true, true, 18, false},
		{"explicit zero post is not absent", source, group, true, true, 0, false},
		{"named broadcast is not the discussion", source, &wire.Channel{ID: 99, Broadcast: true}, true, true, 17, false},
		{"named basic group is not a supergroup", source, &wire.Chat{ID: 99}, false, false, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := discussionManager(t)
			var dest wire.PeerClass = &wire.PeerChannel{ChannelID: 99}
			if _, ok := tc.chat.(*wire.Chat); ok {
				dest = &wire.PeerChat{ChatID: 99}
			}
			root := &wire.Message{ID: 555, PeerID: dest}
			if tc.from != nil {
				root.SetFromID(tc.from)
			}
			if tc.header {
				var f wire.MessageFwdHeader
				if tc.hasPost {
					f.SetChannelPost(tc.post)
				}
				root.SetFwdFrom(f)
			}
			api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{Messages: []wire.MessageClass{root}, Chats: []wire.ChatClass{tc.chat}}}
			got, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
			if tc.want {
				if err != nil || got != (DiscussionTarget{PeerKey: "channel:99", MsgID: 555}) {
					t.Fatalf("target=%+v err=%v", got, err)
				}
			} else if !errors.Is(err, ErrCommentsClosed) || got != (DiscussionTarget{}) {
				t.Fatalf("unexpected target=%+v err=%v", got, err)
			}
		})
	}
}

// Original forwards and the post that was last forwarded into a discussion
// use independent message-ID namespaces, even when both channels are the same.
func TestDiscussionDoesNotConfuseTheOriginalForwardWithTheChannelPost(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		original, lastChannel  int64
		originalPost, lastPost int
		want                   bool
	}{
		{"repost of another channel", 70, 10, 400, 17, true},
		{"repost from earlier in the same channel", 10, 10, 400, 17, true},
		{"same original number but wrong last hop", 70, 10, 17, 18, false},
		{"wrong last-hop channel with same number", 70, 11, 17, 17, false},
		{"explicit zero last-hop post", 70, 10, 400, 0, false},
		{"invalid last hop despite matching original", 10, 10, 17, 0, false},
		{"negative last-hop post", 70, 10, 400, -1, false},
		{"foreign origin and no optional last hop", 70, 0, 400, 0, true},
		{"known same-channel origin but different post", 10, 0, 400, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := discussionManager(t)
			root := &wire.Message{ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}
			root.SetFromID(&wire.PeerChannel{ChannelID: 10})
			var f wire.MessageFwdHeader
			f.SetFromID(&wire.PeerChannel{ChannelID: tc.original})
			f.SetChannelPost(tc.originalPost)
			if tc.lastChannel != 0 {
				f.SetSavedFromPeer(&wire.PeerChannel{ChannelID: tc.lastChannel})
				f.SetSavedFromMsgID(tc.lastPost)
			}
			root.SetFwdFrom(f)
			api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{Messages: []wire.MessageClass{root}, Chats: []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}}}}
			got, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
			if tc.want {
				if err != nil || got != (DiscussionTarget{PeerKey: "channel:99", MsgID: 555}) {
					t.Fatalf("target=%+v err=%v", got, err)
				}
			} else if !errors.Is(err, ErrCommentsClosed) || got != (DiscussionTarget{}) {
				t.Fatalf("unexpected target=%+v err=%v", got, err)
			}
		})
	}
}

func TestDiscussionGroupedMediaUsesOnlyTheRoot(t *testing.T) {
	// A newer sibling is part of the same album, but it cannot supply the
	// root's sender or post id. Only the last row names the comment thread.
	copyOf := func(id, post int) *wire.Message {
		m := &wire.Message{ID: id, PeerID: &wire.PeerChannel{ChannelID: 99}}
		m.SetFromID(&wire.PeerChannel{ChannelID: 10})
		m.SetGroupedID(123456)
		var f wire.MessageFwdHeader
		f.SetChannelPost(post)
		m.SetFwdFrom(f)
		return m
	}
	for _, tc := range []struct {
		name          string
		sibling, root int
		want          bool
	}{
		{"root matches", 18, 17, true},
		{"only sibling matches", 17, 18, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := discussionManager(t)
			api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
				Messages: []wire.MessageClass{copyOf(556, tc.sibling), copyOf(555, tc.root)},
				Chats:    []wire.ChatClass{&wire.Channel{ID: 99, Megagroup: true, AccessHash: 42}},
			}}
			got, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
			if len(api.calls) != 1 {
				t.Fatalf("got %d calls for a single album", len(api.calls))
			}
			if tc.want {
				if err != nil || got != (DiscussionTarget{PeerKey: "channel:99", MsgID: 555}) {
					t.Fatalf("album target=%+v err=%v", got, err)
				}
			} else if !errors.Is(err, ErrCommentsClosed) || got != (DiscussionTarget{}) {
				t.Fatalf("sibling authorized an unrelated root: %+v, %v", got, err)
			}
		})
	}
}

func TestDiscussionChecksLinkedGroupOnlyForExactSourcePost(t *testing.T) {
	for _, tc := range []struct {
		name   string
		peer   int64
		post   int
		linked int64
		want   bool
	}{
		{"same group", 10, 17, 99, true},
		{"different group", 10, 17, 88, false},
		{"same id in another channel", 11, 17, 88, true},
		{"another post in the same channel", 10, 18, 88, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := discussionManager(t)
			post := &wire.Message{ID: tc.post, PeerID: &wire.PeerChannel{ChannelID: tc.peer}}
			replies := wire.MessageReplies{Comments: true, Replies: 2}
			replies.SetChannelID(tc.linked)
			post.SetReplies(replies)
			root := &wire.Message{ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}
			root.SetFromID(&wire.PeerChannel{ChannelID: 10})
			api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
				Messages: []wire.MessageClass{post, root},
				Chats:    []wire.ChatClass{&wire.Channel{ID: 99, Megagroup: true, AccessHash: 42}},
			}}
			got, err := m.discussion(context.Background(), api, live(), "channel:10", 17)
			if len(api.calls) != 1 {
				t.Fatalf("got %d calls, want one", len(api.calls))
			}
			if tc.want {
				if err != nil || got != (DiscussionTarget{PeerKey: "channel:99", MsgID: 555}) {
					t.Fatalf("target=%+v err=%v", got, err)
				}
			} else if !errors.Is(err, ErrCommentsClosed) || got != (DiscussionTarget{}) {
				t.Fatalf("unexpected target=%+v err=%v", got, err)
			}
		})
	}
}
