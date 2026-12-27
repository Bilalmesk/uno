package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A forum's history is not the chat's history. Each topic is its own
// conversation, and Telegram reads one with messages.getReplies, whose MsgID is
// the topic's root message - this client's getHistory has no topic field at all,
// so that call is the only way to ask for a topic's messages.
//
// This is the read a topic switch is built on. The topic list and the bar are
// already on main; nothing here draws anything.

// topicReadRPC is the one call a topic page needs. It is a separate interface
// from historyReadRPC so a peer-wide reader does not have to implement it.
type topicReadRPC interface {
	MessagesGetReplies(context.Context, *tg.MessagesGetRepliesRequest) (tg.MessagesMessagesClass, error)
}

// HistoryPageInTopic loads one page of a single topic's history.
//
// The page is built from this answer rather than read back from the chat's
// cache: the store keys a row by peer and carries no topic id, so reading it
// back would mix the forum's topics together, which is the one thing this call
// exists to prevent. The rows are still cached, so the chat's own history sees
// them, and a later topic-aware store can read them back without changing the
// shape of this call.
func (m *Manager) HistoryPageInTopic(ctx context.Context, peerKey string, topic, before, limit int) (MessagePage, error) {
	if topic <= 0 {
		return MessagePage{}, errors.New("no forum topic was named")
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return MessagePage{}, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return m.readTopicPage(ctx, client.API(), peerKey, topic, before, limit, current)
}

func (m *Manager) readTopicPage(ctx context.Context, rpc topicReadRPC, peerKey string, topic, before, limit int,
	current func() bool,
) (MessagePage, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return MessagePage{}, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	refill := m.st.CollectRefillEpoch()
	res, err := m.historyReadCall(ctx, func(c context.Context) (tg.MessagesMessagesClass, error) {
		return readTopicResponse(c, rpc, &tg.MessagesGetRepliesRequest{
			Peer: ip, MsgID: topic, OffsetID: before, Limit: limit,
		}, current)
	}, current)
	if err != nil {
		return MessagePage{}, err
	}
	msgs, users, chats := unpackMessages(res)
	var page MessagePage
	applied, err := m.st.ApplyRefillIfCurrentAdmitted(refill, func(write func(store.Message) (bool, error)) error {
		if ctx.Err() != nil || !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		cursor := 0
		for _, msg := range msgs {
			if msg == nil {
				continue
			}
			// The answer has to belong to this chat and to this topic. A reply
			// header naming another root is that topic's message, and a page
			// carrying it would show two conversations at once.
			if key, ok := PeerKey(msg.PeerID); !ok || key != peerKey {
				continue
			}
			if !topicMember(msg, topic) {
				continue
			}
			if before > 0 && msg.ID >= before {
				continue
			}
			row := m.messageForCache(peerKey, msg)
			// Only a row the store admitted is part of the page: a message
			// removed since this page started is skipped there, and handing it
			// back would show what the store just refused.
			admitted, err := write(row)
			if err != nil {
				return err
			}
			if !admitted {
				continue
			}
			page.Messages = append(page.Messages, row)
			if cursor == 0 || msg.ID < cursor {
				cursor = msg.ID
			}
		}
		page.NextBefore = cursor
		return nil
	})
	if err != nil {
		return MessagePage{}, err
	}
	if !applied {
		return MessagePage{}, ErrHistoryRefillStale
	}
	if ctx.Err() != nil || !current() {
		return MessagePage{}, errStaleLinkRead
	}
	return page, nil
}

// topicMember reports whether a message belongs to the named topic. Telegram
// marks a topic's messages with a reply header that names the topic's root; a
// header naming a different root is another topic's message, and a message with
// no header at all is not part of any topic.
func topicMember(msg *tg.Message, topic int) bool {
	// The field is read rather than GetReplyTo: that accessor answers only when
	// the reply flag bit is set, so a header carried without it would read as no
	// header at all and the topic's own message would be dropped.
	raw := msg.ReplyTo
	if raw == nil {
		return false
	}
	// The interface does not carry the field: reply_to_top_id lives on the
	// ordinary header, and a header of any other shape is not a topic's.
	hdr, ok := raw.(*tg.MessageReplyHeader)
	if !ok || hdr == nil {
		return false
	}
	return hdr.ReplyToTopID == topic
}

// readTopicResponse is readHistoryResponse for the topic call: the same
// staleness checks either side of the RPC, and the same channel error mapping.
func readTopicResponse(ctx context.Context, rpc topicReadRPC, req *tg.MessagesGetRepliesRequest,
	current func() bool,
) (tg.MessagesMessagesClass, error) {
	if ctx.Err() != nil || !current() {
		return nil, errStaleLinkRead
	}
	res, err := rpc.MessagesGetReplies(ctx, req)
	if ctx.Err() != nil || !current() {
		return nil, errStaleLinkRead
	}
	if err != nil {
		if _, channel := req.Peer.(*tg.InputPeerChannel); channel {
			return nil, channelError(err)
		}
		return nil, err
	}
	if res == nil {
		return nil, errors.New("Telegram answered the topic with nothing")
	}
	return res, nil
}
