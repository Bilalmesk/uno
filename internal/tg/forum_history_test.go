package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type topicWireFunc func(context.Context, *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error)

func (f topicWireFunc) MessagesGetReplies(ctx context.Context, req *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
	return f(ctx, req)
}

// A topic is read with messages.getReplies and the topic's root as MsgID: this
// client's getHistory carries no topic field, so the root is the only thing that
// scopes the answer. The request is the assertion here - a page asked for
// without the root would come back as the forum's own history.
func TestATopicPageAsksForTheTopicRoot(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	asked := 0
	fixture := topicWireFunc(func(_ context.Context, req *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		asked++
		ip, ok := req.Peer.(*tg.InputPeerChannel)
		if !ok || ip.ChannelID != 9 || ip.AccessHash != 44 {
			t.Fatalf("the topic was asked for on the wrong peer: %#v", req.Peer)
		}
		if req.MsgID != topic {
			t.Fatalf("MsgID = %d; want the topic root %d, which is what scopes the answer", req.MsgID, topic)
		}
		if req.OffsetID != 500 || req.Limit != 20 {
			t.Fatalf("offset %d limit %d; want the page asked for (500, 20)", req.OffsetID, req.Limit)
		}
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 480, PeerID: &tg.PeerChannel{ChannelID: 9}, Message: "in the topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 500, 20, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if asked != 1 {
		t.Fatalf("the topic was asked for %d times; want exactly one page", asked)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 480 {
		t.Fatalf("page = %+v; want the topic's own message", page.Messages)
	}
	if page.NextBefore != 480 {
		t.Fatalf("NextBefore = %d; want the oldest id on the page, 480", page.NextBefore)
	}
}

// The answer to a topic read is still a page of a chat, and Telegram can send a
// message from another topic in it. Showing that would put two conversations on
// one screen, which is the defect this whole slice exists to keep out.
func TestATopicPageNeverMixesAnotherTopicsMessages(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 300, PeerID: peer, Message: "this topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 299, PeerID: peer, Message: "another topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: 43, ForumTopic: true}},
				&tg.Message{ID: 298, PeerID: peer, Message: "no topic at all"},
				&tg.Message{ID: 297, PeerID: &tg.PeerChannel{ChannelID: 10}, Message: "another chat",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 4,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 {
		t.Fatalf("page holds %d messages; want only the one in topic %d: %+v", len(page.Messages), topic, page.Messages)
	}
	if page.Messages[0].MsgID != 300 || page.Messages[0].Text != "this topic" {
		t.Fatalf("page = %+v; want the topic's own message", page.Messages)
	}
	if page.NextBefore != 300 {
		t.Fatalf("NextBefore = %d; want 300, the oldest id this topic actually has", page.NextBefore)
	}
}

// The page is built from the answer, so it has to agree with the store about
// what happened to the answer: a message removed while the page was loading is
// skipped by the guarded writer, and handing it back would show a row the store
// just refused.
func TestATopicPageLeavesOutAMessageRemovedWhileItLoaded(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 480, Text: "timed out", AutoDelete: true}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		// The removal lands while the page is in flight, which is exactly the
		// race the guarded write exists for.
		if err := st.DeleteMessage(key, 480); err != nil {
			t.Fatal(err)
		}
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 480, PeerID: peer, Message: "timed out",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 0 {
		t.Fatalf("page = %+v; want the removed message left out", page.Messages)
	}
	// The cursor is this page's progress through the wire, not through what it
	// chose to draw: the refused row was still a place the page reached, and
	// stopping at zero would make the reader load it again for ever.
	if page.NextBefore != 480 {
		t.Fatalf("NextBefore = %d; want 480, the boundary this page moved past", page.NextBefore)
	}
}

// A page that comes back with this topic's rows and no movement is a stall, not
// the end of the topic: reading it as terminal strands every older message
// behind the boundary row.
func TestATopicPageThatRepeatsItsBoundaryIsAStall(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 500, PeerID: peer, Message: "the boundary row again",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 500, 50, func() bool { return true })
	if !errors.Is(err, ErrTopicPageStalled) {
		t.Fatalf("err = %v page = %+v; want a stall rather than a terminal page", err, page)
	}
}

// An answer with no rows of this topic at all is the end of the topic, and says
// so by being empty rather than by stalling.
func TestATopicPageWithNoRowsOfThisTopicEnds(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 490, PeerID: peer, Message: "another topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: 43, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 500, 50, func() bool { return true })
	if err != nil {
		t.Fatalf("err = %v; an answer with no rows of this topic ends the topic", err)
	}
	if len(page.Messages) != 0 || page.NextBefore != 0 {
		t.Fatalf("page = %+v cursor = %d; want an empty terminal page", page.Messages, page.NextBefore)
	}
}

// The page is the store's rows for the ids the answer admitted, not the wire
// copies: this device can already hold a newer edit of the same message, and a
// page that returned the wire row would put the older text back on screen.
func TestATopicPageShowsTheStoreRowNotTheWireCopy(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 470, Text: "the newer edit", EditTS: 222}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 470, PeerID: peer, Message: "the older text the wire still carries",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 || page.Messages[0].Text != "the newer edit" {
		t.Fatalf("page = %+v; want the store's newer edit, not the wire copy", page.Messages)
	}
}

// A service message is not drawn, but it is still this topic's row and still a
// place the page has reached: a page whose only scoped row is a service message
// has to move its cursor, or every older message behind it is stranded.
func TestATopicPageCursorMovesPastAServiceMessageItDoesNotDraw(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.MessageService{ID: 480, PeerID: peer,
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 500, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 0 {
		t.Fatalf("page = %+v; a service message is not drawn", page.Messages)
	}
	if page.NextBefore != 480 {
		t.Fatalf("NextBefore = %d; want the cursor to move past the service message to 480", page.NextBefore)
	}
}

// One answer can carry the same row twice. It is still one message, and a page
// that appended it twice would show it twice.
func TestATopicPageShowsARepeatedRowOnce(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	row := &tg.Message{ID: 480, PeerID: peer, Message: "said once",
		ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{Messages: []tg.MessageClass{row, row}, Count: 2}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 480 {
		t.Fatalf("page = %+v; want the repeated row once", page.Messages)
	}
}

// A direct reply to the topic's root carries the root as its reply target and no
// top id. It is in the topic, and a filter that only read the top id dropped it.
func TestATopicAcceptsADirectReplyToItsRoot(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 481, PeerID: peer, Message: "a direct reply to the root",
					ReplyTo: &tg.MessageReplyHeader{ForumTopic: true, ReplyToMsgID: topic}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 481 {
		t.Fatalf("page = %+v; want the direct reply to the root in the topic", page.Messages)
	}
}

// A reply in a chat that is not a forum can carry the same number as a topic
// root. Without the forum flag it is an ordinary thread reply, not a member.
func TestATopicRejectsANonForumReplyWithTheSameNumber(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 482, PeerID: peer, Message: "an ordinary thread reply",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic}},
			},
			Count: 1,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 0 {
		t.Fatalf("page = %+v; want a non-forum reply kept out of the topic", page.Messages)
	}
}

// A message id that is not a message is not a place in the topic either, and it
// cannot become the cursor.
func TestATopicPageDropsANegativeMessageID(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: -2, PeerID: peer, Message: "not a message",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 483, PeerID: peer, Message: "a real one",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 2,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 483 {
		t.Fatalf("page = %+v; want only the real message", page.Messages)
	}
	if page.NextBefore != 483 {
		t.Fatalf("NextBefore = %d; want 483, never the negative id", page.NextBefore)
	}
}

// Found by dot33's question rather than by a live case: a reply header can name
// the peer its thread lives in, and the root it names is a bare number. A
// message in this chat whose thread belongs to another peer with the same number
// would read as this topic's, so the header's peer has to be this one.
func TestATopicRefusesAThreadRootedInAnotherPeer(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 484, PeerID: peer, Message: "a thread rooted in another chat",
					ReplyTo: &tg.MessageReplyHeader{
						ForumTopic: true, ReplyToTopID: topic,
						ReplyToPeerID: &tg.PeerChannel{ChannelID: 10},
					}},
				&tg.Message{ID: 485, PeerID: peer, Message: "a thread rooted here",
					ReplyTo: &tg.MessageReplyHeader{
						ForumTopic: true, ReplyToTopID: topic,
						ReplyToPeerID: &tg.PeerChannel{ChannelID: 9},
					}},
			},
			Count: 2,
		}, nil
	})
	page, err := m.readTopicPage(t.Context(), fixture, key, topic, 0, 50, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 485 {
		t.Fatalf("page = %+v; want only the row whose thread is rooted in this peer", page.Messages)
	}
}

// The row is where every path that trusts the stored marker reads from, so the
// peer-qualified decision has to be made when it is written and not only when a
// topic page is built. Dot's three cases, on the row itself: a forum reply
// rooted here is a topic member; a thread rooted in another chat with the same
// number is not, whatever its flag says; an ordinary non-forum reply is not.
func TestTheStoredRowCarriesThePeerQualifiedTopic(t *testing.T) {
	m, _ := keepManager(t)
	peer := &tg.PeerChannel{ChannelID: 9}
	for _, tc := range []struct {
		name string
		hdr  *tg.MessageReplyHeader
		mark store.ForumTopicMark
		root int
	}{
		{"forum reply rooted here", &tg.MessageReplyHeader{ForumTopic: true, ReplyToTopID: 42},
			store.ForumTopicYes, 42},
		{"thread rooted in another chat",
			&tg.MessageReplyHeader{ForumTopic: true, ReplyToTopID: 42, ReplyToPeerID: &tg.PeerChannel{ChannelID: 10}},
			store.ForumTopicNo, 0},
		{"ordinary non-forum reply", &tg.MessageReplyHeader{ReplyToTopID: 42}, store.ForumTopicNo, 0},
	} {
		row := m.messageForCache("channel:9", &tg.Message{ID: 900, PeerID: peer, ReplyTo: tc.hdr})
		if row.ForumTopic != tc.mark || row.ForumTopicRoot != tc.root {
			t.Fatalf("%s: stored forum=%d root=%d; want forum=%d root=%d",
				tc.name, row.ForumTopic, row.ForumTopicRoot, tc.mark, tc.root)
		}
	}
}
