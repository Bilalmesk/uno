package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A quote whose original is not in this device's cache used to say "press to
// load the original message". That is a prompt for something the app can do
// itself: the message exists, the account may read it, and one request answers
// it. This is that request.

// ErrReplySourceOffline is the answer when there is no signed-in session.
var ErrReplySourceOffline = errors.New("Connect to Telegram to read that message.")

// ErrReplySourceGone is the answer when the message is not there any more: the
// quote keeps the line it has rather than waiting for something that will not
// arrive.
var ErrReplySourceGone = errors.New("That message is no longer available.")

// replySourceRPC is the read this needs. A channel answers through
// channels.getMessages and everything else through messages.getMessages, which
// is why both are here.
type replySourceRPC interface {
	ChannelsGetMessages(context.Context, *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error)
	MessagesGetMessages(context.Context, []tg.InputMessageClass) (tg.MessagesMessagesClass, error)
}

// ReplySource answers one quote: the name and first line of the message it
// quotes.
//
// The cache answers first, because most quotes point at something this device
// already holds. When it does not, the message is fetched once, stored the way
// any other arrival is, and answered from that row - so the next quote of the
// same message costs nothing.
func (m *Manager) ReplySource(ctx context.Context, peerKey string, msgID int) (store.ReplyPreview, error) {
	if msgID <= 0 || msgID > 1<<31-1 {
		return store.ReplyPreview{}, ErrReplySourceGone
	}
	if preview, ok, err := m.st.ReplyPreviewOf(ctx, peerKey, msgID); err != nil {
		return store.ReplyPreview{}, err
	} else if ok {
		return preview, nil
	}
	// The message is not one this device would print. If it holds the row and
	// hides it, the answer is that it is not available - not a request to
	// Telegram for the line the hide took away.
	if hidden, err := m.st.ReplyPreviewHidden(ctx, peerKey, msgID); err != nil {
		return store.ReplyPreview{}, err
	} else if hidden {
		return store.ReplyPreview{}, ErrReplySourceGone
	}
	client, current := m.linkReadSession(ctx)
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	return m.replySource(ctx, client.API(), current, peerKey, msgID)
}

func (m *Manager) replySource(ctx context.Context, api replySourceRPC, current func() bool, key string, id int) (store.ReplyPreview, error) {
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return store.ReplyPreview{}, err
	}
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	// Register before the remote read, including an absent source. A deletion
	// can retire this identity even if there was never a cached row to remove.
	read, err := m.st.BeginReplyRead(key, id)
	if err != nil {
		return store.ReplyPreview{}, err
	}
	defer m.st.EndReplyRead(read)
	asked := []tg.InputMessageClass{&tg.InputMessageID{ID: id}}
	var reply tg.MessagesMessagesClass
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash},
			ID:      asked,
		})
	default:
		reply, err = api.MessagesGetMessages(ctx, asked)
	}
	if err != nil {
		return store.ReplyPreview{}, humanError(err)
	}
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	messages, users, chats := unpackMessages(reply)
	var found *tg.Message
	for _, msg := range messages {
		if msg == nil || msg.ID != id {
			continue
		}
		// The message has to be the one that was asked for, in the chat that
		// asked: a reply naming another chat is not this quote's original.
		if msgPeer, ok := PeerKey(msg.PeerID); !ok || msgPeer != key {
			continue
		}
		found = msg
		break
	}
	if found == nil {
		return store.ReplyPreview{}, ErrReplySourceGone
	}
	// Storing it is what makes the answer cheap next time: the row is the same
	// row an arrival writes, so the page's own preview read finds it - written
	// the way every other server answer is, under the refill generation it was
	// asked in. A row removed since then is skipped, and the answer is that the
	// message is gone.
	applied, err := m.st.ApplyReplyRead(read, func(write func(store.Message) error) error {
		if !current() {
			return ErrReplySourceOffline
		}
		m.absorbEntities(users, chats)
		if !current() {
			return ErrReplySourceOffline
		}
		return write(m.messageForCache(key, found))
	})
	if err != nil {
		return store.ReplyPreview{}, err
	}
	if !applied {
		return store.ReplyPreview{}, ErrReplySourceGone
	}
	// The answer is the row the store admits, read back the way the page's own
	// previews read it - not the message that was fetched. A hide, a timer that
	// removed the row, or a newer edit that arrived while this request was in
	// flight is the newer fact, and the quote answers with what is there now.
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	preview, ok, err := m.st.ReplyReadPreview(ctx, read)
	if err != nil {
		return store.ReplyPreview{}, err
	}
	if !ok {
		return store.ReplyPreview{}, ErrReplySourceGone
	}
	if !current() {
		return store.ReplyPreview{}, ErrReplySourceOffline
	}
	return preview, nil
}
