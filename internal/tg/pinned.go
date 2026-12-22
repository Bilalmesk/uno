package tg

import (
	"context"
	"fmt"
	"time"

	"github.com/gotd/td/telegram"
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
	m.dispatcher.OnPinnedMessages(func(ctx context.Context, _ tg.Entities, update *tg.UpdatePinnedMessages) error {
		key, ok := PeerKey(update.Peer)
		if !ok {
			return nil
		}
		return m.applyPinUpdate(ctx, key, update.Pinned, update.Messages)
	})
	m.dispatcher.OnPinnedChannelMessages(func(ctx context.Context, _ tg.Entities, update *tg.UpdatePinnedChannelMessages) error {
		if update.ChannelID <= 0 {
			return nil
		}
		return m.applyPinUpdate(ctx, fmt.Sprintf("channel:%d", update.ChannelID), update.Pinned, update.Messages)
	})
}

func (m *Manager) applyPinUpdate(ctx context.Context, key string, pinned bool, ids []int) error {
	m.mu.Lock()
	if ctx.Err() != nil {
		m.mu.Unlock()
		return nil
	}
	if pinned {
		defer m.mu.Unlock()
		id := 0
		for _, candidate := range ids {
			if candidate > id && candidate <= 1<<31-1 {
				id = candidate
			}
		}
		if id == 0 {
			return nil
		}
		delete(m.pinLookups, key) // Even a new pin of the same ID supersedes the lookup.
		if err := m.st.SetDialogPinnedMessage(key, id); err != nil {
			return err
		}
		m.publishDialogPin(key, id)
		return nil
	}
	observed, err := m.st.DialogPinIfListed(key, ids)
	if err != nil || observed == 0 {
		m.mu.Unlock()
		return err
	}
	// Saved Messages keeps its existing behavior; its pin rules are separate.
	if m.self != nil && key == fmt.Sprintf("user:%d", m.self.ID) {
		defer m.mu.Unlock()
		return m.replaceDialogPin(key, observed, 0)
	}
	if m.pinSource == nil && (m.client == nil || m.self == nil || m.state != StateReady) {
		m.mu.Unlock()
		return nil
	}
	if m.pinLookups == nil {
		m.pinLookups = make(map[string]*int)
	}
	ticket := new(int)
	m.pinLookups[key] = ticket
	client, self, state := m.client, m.self, m.state
	m.mu.Unlock()
	askCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	value, known := m.pinnedFromChat(askCtx, client, key)
	withinDeadline := askCtx.Err() == nil
	cancel()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pinLookups[key] != ticket {
		return nil
	}
	delete(m.pinLookups, key)
	if !known || !withinDeadline || ctx.Err() != nil || value < 0 || value > 1<<31-1 ||
		m.client != client || m.self != self || m.state != state {
		return nil
	}
	return m.replaceDialogPin(key, observed, value)
}

// replaceDialogPin is called with mu held so the event follows the write.
func (m *Manager) replaceDialogPin(key string, observed, remaining int) error {
	written, err := m.st.CompareDialogPin(key, observed, remaining)
	if err == nil && written {
		m.publishDialogPin(key, remaining)
	}
	return err
}

func (m *Manager) publishDialogPin(key string, id int) {
	m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{
		"peer_key":       key,
		"pinned_message": id,
	}})
}

// pinnedFromChat asks the chat which message it pins. A chat that does not
// answer leaves the banner as it is rather than clearing it on a guess.
func (m *Manager) pinnedFromChat(ctx context.Context, client *telegram.Client, key string) (int, bool) {
	if m.pinSource != nil {
		return m.pinSource(ctx, key)
	}
	if client == nil || ctx.Err() != nil {
		return 0, false
	}
	peer, err := m.inputPeer(key)
	if err != nil || folderPeerKey(peer, 0) != key {
		return 0, false
	}
	api := client.API()
	switch p := peer.(type) {
	case *tg.InputPeerUser:
		return pinnedFromUser(ctx, api, p)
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

type privatePinRPC interface {
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
}

// An incomplete cache entry cannot resolve a private peer. Only the matching
// user's full response can distinguish no pin from an unknown pin.
func pinnedFromUser(ctx context.Context, api privatePinRPC, peer *tg.InputPeerUser) (int, bool) {
	if peer == nil || peer.UserID <= 0 || peer.AccessHash == 0 || ctx.Err() != nil {
		return 0, false
	}
	result, err := api.UsersGetFullUser(ctx, &tg.InputUser{UserID: peer.UserID, AccessHash: peer.AccessHash})
	if err != nil || result == nil || result.FullUser.ID != peer.UserID || ctx.Err() != nil {
		return 0, false
	}
	id := result.FullUser.PinnedMsgID
	if id < 0 || id > 1<<31-1 {
		return 0, false
	}
	return id, true
}
