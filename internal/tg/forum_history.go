package tg

import (
	"context"
	"database/sql"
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

// ErrTopicPageStalled says the answer came back with this topic's rows but none
// older than the boundary it was asked for. It is not the end of the topic: an
// empty answer is. A caller that reads a stalled page as terminal strands every
// older message behind the boundary row.
var ErrTopicPageStalled = errors.New("this topic page made no progress")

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
	services := unpackServices(res)
	var page MessagePage
	// The page is projected from the store after the guarded writes, not handed
	// back as the wire copies: this device can already hold a newer edit of the
	// same message, or a deletion that was kept, and the wire row would undo
	// both on screen. admitted keeps the exact ids, in wire order.
	var admitted []int
	seen := make(map[int]bool, len(msgs))
	var cursor int
	scoped := 0
	applied, err := m.st.ApplyRefillIfCurrentAdmitted(refill, func(write func(store.Message) (bool, error)) error {
		if ctx.Err() != nil || !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil || msg.ID <= 0 {
				continue
			}
			// The answer has to belong to this chat and to this topic. A reply
			// header naming another root is that topic's message, and a page
			// carrying it would show two conversations at once.
			if key, ok := PeerKey(msg.PeerID); !ok || key != peerKey {
				continue
			}
			if !topicMember(msg, topic, peerKey) {
				continue
			}
			if before > 0 && msg.ID >= before {
				scoped++
				continue
			}
			scoped++
			// The cursor is the page's progress through the wire, not through
			// what it chose to draw: a scoped message the store refused is still
			// a row this page moved past, and stopping there would strand the
			// older messages behind it.
			if cursor == 0 || msg.ID < cursor {
				cursor = msg.ID
			}
			// Only a row the store admitted is part of the page: a message
			// removed since this page started is skipped there, and handing it
			// back would show what the store just refused.
			ok, err := write(m.messageForCache(peerKey, msg))
			if err != nil {
				return err
			}
			// A repeated row in one answer is still one row: the page and the
			// cursor must not show it twice.
			if ok && !seen[msg.ID] {
				seen[msg.ID] = true
				admitted = append(admitted, msg.ID)
			}
		}
		// A service message is not drawn, but it is still this topic's message
		// and still a place the page has reached: it moves the cursor and no
		// more.
		for _, svc := range services {
			if svc == nil || svc.ID <= 0 || !topicMemberOf(svc.ReplyTo, topic, peerKey) {
				continue
			}
			if key, ok := PeerKey(svc.PeerID); !ok || key != peerKey {
				continue
			}
			if before > 0 && svc.ID >= before {
				scoped++
				continue
			}
			scoped++
			if cursor == 0 || svc.ID < cursor {
				cursor = svc.ID
			}
		}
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
	// A page with this topic's rows and no movement is a stall, not the end.
	if scoped > 0 && cursor == 0 {
		return MessagePage{}, ErrTopicPageStalled
	}
	// The page is the store's rows for the ids this answer admitted, in the
	// order the answer carried them. A row removed between the write and this
	// read is simply not on the page.
	for _, id := range admitted {
		row, err := m.st.GetMessage(peerKey, id)
		// A row that is gone is simply not on the page. Any other failure is the
		// store failing, and an empty page would report that as "nothing here".
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return MessagePage{}, err
		}
		page.Messages = append(page.Messages, row)
	}
	// The session can move while those rows are being read as well, and the page
	// is handed back after this point.
	if ctx.Err() != nil || !current() {
		return MessagePage{}, errStaleLinkRead
	}
	page.NextBefore = cursor
	return page, nil
}

// topicMember reports whether a message belongs to the named topic. Telegram
// marks a topic's messages with a reply header that names the topic's root; a
// header naming a different root is another topic's message, and a message with
// no header at all is not part of any topic.
func topicMember(msg *tg.Message, topic int, peerKey string) bool {
	// The field is read rather than GetReplyTo: that accessor answers only when
	// the reply flag bit is set, so a header carried without it would read as no
	// header at all and the topic's own message would be dropped.
	return topicMemberOf(msg.ReplyTo, topic, peerKey)
}

// topicMemberOf is the same rule for any row that carries a reply header,
// including the service messages a topic's history can contain.
func topicMemberOf(raw tg.MessageReplyHeaderClass, topic int, peerKey string) bool {
	// The interface does not carry the field: reply_to_top_id lives on the
	// ordinary header, and a header of any other shape is not a topic's.
	hdr, ok := raw.(*tg.MessageReplyHeader)
	if !ok || hdr == nil {
		return false
	}
	// A topic's message carries the forum flag. Without it the header is an
	// ordinary thread reply in a chat that is not a forum, and matching numbers
	// there say nothing about topics.
	if !hdr.ForumTopic {
		return false
	}
	// A reply header can name the peer its thread lives in - the discussion
	// group of a channel post, say - and that peer is not the message's own.
	// The root is a bare number, so a thread in another chat with the same
	// number would read as this topic's. When the header names a peer, it has to
	// be the one being read; a peer that cannot be resolved is not this one.
	if hdr.ReplyToPeerID != nil {
		key, ok := PeerKey(hdr.ReplyToPeerID)
		if !ok || key != peerKey {
			return false
		}
	}
	if hdr.ReplyToTopID == topic {
		return true
	}
	// A direct reply to the topic's root carries the root as its reply target
	// and no top id. It is in the topic, and a filter that only read the top id
	// dropped it.
	return hdr.ReplyToTopID == 0 && hdr.ReplyToMsgID == topic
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
