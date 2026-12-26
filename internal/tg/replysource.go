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
	m.absorbEntities(users, chats)
	// Storing it is what makes the answer cheap next time: the row is the same
	// row an arrival writes, so the page's own preview read finds it.
	cached := m.messageForCache(key, found)
	if _, err := m.st.UpsertMessage(cached); err != nil {
		return store.ReplyPreview{}, err
	}
	return store.ReplyPreview{
		Name: replyPreviewName(cached.SenderKey, m.st),
		Text: cached.Text,
		Kind: cached.MediaKind,
		Out:  cached.Out,
	}, nil
}

// replyPreviewName is the sender's title, the same name a quote prints when the
// message came with the page.
func replyPreviewName(senderKey string, st *store.Store) string {
	if st == nil || senderKey == "" {
		return ""
	}
	peer, err := st.GetPeer(senderKey)
	if err != nil {
		return ""
	}
	return peer.Title
}
