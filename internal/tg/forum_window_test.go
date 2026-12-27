package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// The window around a message is the same read as a page: it has to name the
// topic root, or Telegram answers with the forum's own history and the window
// is built from every conversation at once.
func TestATopicAroundWindowAsksForTheTopicRoot(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	const anchor = 500
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, req *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		ip, ok := req.Peer.(*tg.InputPeerChannel)
		if !ok || ip.ChannelID != 9 || ip.AccessHash != 44 {
			t.Fatalf("the window was asked for on the wrong peer: %#v", req.Peer)
		}
		if req.MsgID != topic {
			t.Fatalf("MsgID = %d; want the topic root %d, which is what scopes the answer", req.MsgID, topic)
		}
		if req.OffsetID != anchor || req.AddOffset != -topicWindowRadius || req.Limit != 2*topicWindowRadius+1 {
			t.Fatalf("offset %d add %d limit %d; want the window asked for around %d",
				req.OffsetID, req.AddOffset, req.Limit, anchor)
		}
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 502, PeerID: peer, Message: "newer",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 500, PeerID: peer, Message: "the anchor",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 498, PeerID: peer, Message: "older",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 3,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, anchor, false, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if anchorID != anchor {
		t.Fatalf("anchor = %d; want %d", anchorID, anchor)
	}
	want := []int{498, 500, 502}
	if len(rows) != len(want) {
		t.Fatalf("window holds %d rows; want %v", len(rows), want)
	}
	for i, id := range want {
		if rows[i].MsgID != id {
			t.Fatalf("window row %d = %d; want %v", i, rows[i].MsgID, want)
		}
	}
}

// The cache holds every topic of a forum under one peer key, so a window read
// back from it would mix conversations. This window comes from the answer
// alone, and another topic's message in that answer stays out of it.
func TestATopicAroundWindowNeverMixesAnotherTopicsMessages(t *testing.T) {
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
				&tg.Message{ID: 501, PeerID: peer, Message: "this topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 500, PeerID: peer, Message: "another topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: 43, ForumTopic: true}},
				&tg.Message{ID: 499, PeerID: peer, Message: "no topic at all"},
			},
			Count: 3,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 501, false, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if anchorID != 501 {
		t.Fatalf("anchor = %d; want 501", anchorID)
	}
	if len(rows) != 1 || rows[0].MsgID != 501 || rows[0].Text != "this topic" {
		t.Fatalf("window = %+v; want only the message in topic %d", rows, topic)
	}
}

// A first unread can sit in a gap: Telegram's ids skip, and the message the
// topic's unread count points at may not exist. Only a landing may advance to
// the next message that does, and only when the answer straddles the gap.
func TestATopicUnreadLandsOnTheNextMessageAfterAGap(t *testing.T) {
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
				&tg.Message{ID: 502, PeerID: peer, Message: "the first unread that still exists",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
				&tg.Message{ID: 498, PeerID: peer, Message: "already read",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 2,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 500, true, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if anchorID != 502 {
		t.Fatalf("anchor = %d; want the next message after the gap, 502", anchorID)
	}
	if len(rows) == 0 || rows[len(rows)-1].MsgID != 502 {
		t.Fatalf("window = %+v; want it to open on 502", rows)
	}
}

// A window whose answer never mentions the anchor is not a window: the caller
// shows a cached page instead of pretending the live read succeeded.
func TestATopicWindowWithoutItsAnchorReturnsNothing(t *testing.T) {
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
				&tg.Message{ID: 498, PeerID: peer, Message: "another topic",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: 43, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 500, false, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if rows != nil || anchorID != 0 {
		t.Fatalf("window = %+v anchor = %d; want no window when the answer does not carry the anchor", rows, anchorID)
	}
}

// A window cannot anchor on a row the store refused. The message was removed
// while the window was loading, so the guarded write skips it - and a window
// that kept it would land the reader on a message the store just dropped.
func TestATopicWindowDoesNotAnchorOnARemovedMessage(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 500, Text: "timed out", AutoDelete: true}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		if err := st.DeleteCommonMessages([]int{500}); err != nil {
			t.Fatal(err)
		}
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 500, PeerID: peer, Message: "timed out",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 500, false, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if rows != nil || anchorID != 0 {
		t.Fatalf("window = %+v anchor = %d; want no window on a message the store refused", rows, anchorID)
	}
}

// A session that moves while the window is being applied gets nothing: the page
// always checked this after the refill barrier and the window did not.
func TestATopicWindowLeavesWhenTheSessionMovesWhileItApplies(t *testing.T) {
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
				&tg.Message{ID: 500, PeerID: peer, Message: "the anchor",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	// True for the checks either side of the RPC and the one inside the apply,
	// then false: the session moved after the window was applied.
	calls := 0
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 500, false, func() bool {
		calls++
		return calls <= 3
	})
	if !errors.Is(err, errStaleLinkRead) {
		t.Fatalf("err = %v; want the window to leave with the session that moved", err)
	}
	if rows != nil || anchorID != 0 {
		t.Fatalf("window = %+v anchor = %d; want nothing from an account that moved", rows, anchorID)
	}
}

// The window is what the reader lands on, so it is the store's row and not the
// wire copy: a newer edit already on this device must not be replaced by the
// older text the answer still carries.
func TestATopicWindowShowsTheStoreRowNotTheWireCopy(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	const topic = 42
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 500, Text: "the newer edit", EditTS: 222}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerChannel{ChannelID: 9}
	fixture := topicWireFunc(func(_ context.Context, _ *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error) {
		return &tg.MessagesChannelMessages{
			Messages: []tg.MessageClass{
				&tg.Message{ID: 500, PeerID: peer, Message: "the older text the wire still carries",
					ReplyTo: &tg.MessageReplyHeader{ReplyToTopID: topic, ForumTopic: true}},
			},
			Count: 1,
		}, nil
	})
	rows, anchorID, err := m.topicWindow(t.Context(), fixture, key, topic, 500, false, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if anchorID != 500 || len(rows) != 1 || rows[0].Text != "the newer edit" {
		t.Fatalf("window = %+v anchor = %d; want the store's newer edit at 500", rows, anchorID)
	}
}
