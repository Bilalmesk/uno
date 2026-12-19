package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
)

// PinMessage pins or unpins one message in a chat.
//
// Telegram decides the outcome: this sends the request and lets the pin update
// carry the result back through bindPinnedMessages, so a pin Telegram refuses
// leaves the banner exactly as it was rather than showing a state the account
// does not have.
func (m *Manager) PinMessage(ctx context.Context, peerKey string, msgID int, pin bool) error {
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	if msgID <= 0 {
		return errors.New("that message cannot be pinned")
	}
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return err
	}
	_, err = m.client.API().MessagesUpdatePinnedMessage(ctx, &tg.MessagesUpdatePinnedMessageRequest{
		Peer:  ip,
		ID:    msgID,
		Unpin: !pin,
	})
	return err
}

// bindPinnedMessages keeps the stored pin in step with Telegram.
//
// A pin update names the message ids it applied; an unpin names none, and that
// is how the two are told apart, because Unpin carries no id of its own.
func (m *Manager) bindPinnedMessages() {
	m.dispatcher.OnPinnedMessages(func(_ context.Context, _ tg.Entities, update *tg.UpdatePinnedMessages) error {
		key, ok := PeerKey(update.Peer)
		if !ok {
			return nil
		}
		id := 0
		if update.Pinned {
			for _, candidate := range update.Messages {
				if candidate > id {
					id = candidate
				}
			}
		}
		if err := m.st.SetDialogPinnedMessage(key, id); err != nil {
			return err
		}
		m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{
			"peer_key":       key,
			"pinned_message": id,
		}})
		return nil
	})
}
