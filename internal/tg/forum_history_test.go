package tg

import (
	"context"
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
