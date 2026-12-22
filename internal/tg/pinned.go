package tg

import (
	"context"
	"fmt"
	"time"

	"github.com/gotd/td/tg"
)

type pinRPC interface {
	MessagesUpdatePinnedMessage(context.Context, *tg.MessagesUpdatePinnedMessageRequest) (tg.UpdatesClass, error)
}

// pinSource answers "which message does this chat pin now". An unpin update
// names only what it removed, so the chat has to be asked what remains.
type pinSource func(context.Context, string) (int, bool)

// PinMessage binds the mutation and its result to the same signed-in session.
func (m *Manager) PinMessage(ctx context.Context, peerKey string, msgID int, pin bool) error {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return ErrMessageActionOffline
	}
	return m.pinMessage(ctx, client.API(), current, peerKey, msgID, pin)
}

func (m *Manager) pinMessage(ctx context.Context, api pinRPC, current func() bool, key string, id int, pin bool) error {
	if id <= 0 || id > 1<<31-1 || !current() {
		return ErrMessageActionStale
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return err
	}
	if _, self := peer.(*tg.InputPeerSelf); !self && folderPeerKey(peer, 0) != key {
		return ErrMessageActionStale
	}
	if !current() {
		return ErrMessageActionStale
	}
	result, err := api.MessagesUpdatePinnedMessage(ctx, &tg.MessagesUpdatePinnedMessageRequest{
		Peer: peer, ID: id, Unpin: !pin,
	})
	if err != nil {
		return humanError(err)
	}
	// The initiating client may only receive the update in the RPC reply.
	// Feed it through the same sequencing and gap checks as pushed updates.
	if result == nil || !current() || m.handleRawUpdates(ctx, result) != nil {
		return ErrMessageActionUnconfirmed
	}
	return nil
}

func (m *Manager) bindPinnedMessages() {
	m.dispatcher.OnPinnedMessages(func(_ context.Context, _ tg.Entities, update *tg.UpdatePinnedMessages) error {
		key, ok := PeerKey(update.Peer)
		if !ok {
			return nil
		}
		return m.applyPinUpdate(key, update.Pinned, update.Messages)
	})
	m.dispatcher.OnPinnedChannelMessages(func(_ context.Context, _ tg.Entities, update *tg.UpdatePinnedChannelMessages) error {
		if update.ChannelID <= 0 {
			return nil
		}
		return m.applyPinUpdate(fmt.Sprintf("channel:%d", update.ChannelID), update.Pinned, update.Messages)
	})
}

func (m *Manager) applyPinUpdate(key string, pinned bool, ids []int) error {
	id := 0
	if pinned {
		for _, candidate := range ids {
			if candidate > id && candidate <= 1<<31-1 {
				id = candidate
			}
		}
		if id == 0 {
			return nil
		}
		if err := m.st.SetDialogPinnedMessage(key, id); err != nil {
			return err
		}
	} else {
		cleared, err := m.st.ClearDialogPinIfListed(key, ids)
		if err != nil || !cleared {
			return err
		}
		// The banner was showing the message this update removed. That is only
		// the end of it when the chat pins nothing else: a chat with two pins
		// would lose the indicator while a message is still pinned, which is a
		// banner that lies about the conversation.
		// A Telegram call made from the update dispatcher has to be bounded: a
		// hang here stalls every update queued behind it. Small metadata read,
		// and the no-answer path already leaves the banner alone.
		askCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		remaining, known := m.pinnedFromChat(askCtx, key)
		cancel()
		if known && remaining > 0 {
			id = remaining
			if err := m.st.SetDialogPinnedMessage(key, id); err != nil {
				return err
			}
		}
	}
	m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{
		"peer_key":       key,
		"pinned_message": id,
	}})
	return nil
}

// pinnedFromChat asks the chat which message it pins. A chat that does not
// answer leaves the banner as it is rather than clearing it on a guess.
func (m *Manager) pinnedFromChat(ctx context.Context, key string) (int, bool) {
	if m.pinSource != nil {
		return m.pinSource(ctx, key)
	}
	client, current := m.linkReadSession(ctx)
	if !current() {
		return 0, false
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return 0, false
	}
	api := client.API()
	switch p := peer.(type) {
	case *tg.InputPeerChat:
		full, err := api.MessagesGetFullChat(ctx, p.ChatID)
		if err != nil || full == nil {
			return 0, false
		}
		info, ok := full.FullChat.(*tg.ChatFull)
		if !ok || info == nil || info.ID != p.ChatID {
			return 0, false
		}
		return info.PinnedMsgID, true
	case *tg.InputPeerChannel:
		full, err := api.ChannelsGetFullChannel(ctx, &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash})
		if err != nil || full == nil {
			return 0, false
		}
		info, ok := full.FullChat.(*tg.ChannelFull)
		if !ok || info == nil || info.ID != p.ChannelID {
			return 0, false
		}
		return info.PinnedMsgID, true
	}
	return 0, false
}
