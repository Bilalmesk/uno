package tg

import (
	"context"
	"fmt"
	"strings"
	"sync"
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

// pinGate serializes the banner writes for one chat. The manager mutex is the
// wrong tool for it: the store waits out its busy timeout, and holding mu across
// a write stalls every caller for as long as that takes. What does have to keep
// its order is two authoritative pin writes for the same chat, because a pin
// write is unconditional by design and the store is the source of truth - so
// each chat gets a lock of its own, and the map holds one only while somebody is
// writing.
type pinGate struct {
	mu   sync.Mutex
	refs int
}

// withPinGate runs one banner write under the gate for key. It must be called
// with mu released: it takes mu itself, and mu is never taken while a gate is
// held.
func (m *Manager) withPinGate(key string, write func() error) error {
	m.mu.Lock()
	if m.pinGates == nil {
		m.pinGates = make(map[string]*pinGate)
	}
	gate := m.pinGates[key]
	if gate == nil {
		gate = new(pinGate)
		m.pinGates[key] = gate
	}
	gate.refs++
	m.mu.Unlock()
	gate.mu.Lock()
	err := write()
	gate.mu.Unlock()
	m.mu.Lock()
	gate.refs--
	if gate.refs == 0 {
		delete(m.pinGates, key)
	}
	m.mu.Unlock()
	return err
}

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
		// The write happens with the manager mutex released: the store waits out
		// its busy timeout under contention, and holding mu across it stalls every
		// caller for up to five seconds, which is the app looking frozen. A pin the
		// update names is authoritative, so there is nothing to compare here; what
		// the lock still does is keep the event ordered against the ticket map.
		m.mu.Unlock()
		err := m.withPinGate(key, func() error { return m.st.SetDialogPinnedMessage(key, id) })
		m.mu.Lock()
		if err != nil {
			return err
		}
		m.publishDialogPin(key, id)
		return nil
	}
	m.mu.Unlock()
	observed, err := m.st.DialogPinIfListed(key, ids)
	m.mu.Lock()
	if err != nil || observed == 0 {
		m.mu.Unlock()
		return err
	}
	if strings.HasPrefix(key, "user:") {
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

// replaceDialogPin is called with mu held and returns with it held. It drops the
// lock for the write and takes it again to publish, so a contended store write
// cannot hold the manager mutex for the store's busy timeout. The
// compare-and-swap is the guarantee that a newer banner is not overwritten; the
// cost of not covering write and publish with one lock is that an event for an
// older banner can reach the window just after a newer one, which the next
// refresh corrects.
func (m *Manager) replaceDialogPin(key string, observed, remaining int) error {
	m.mu.Unlock()
	var written bool
	err := m.withPinGate(key, func() error {
		var werr error
		written, werr = m.st.CompareDialogPin(key, observed, remaining)
		return werr
	})
	m.mu.Lock()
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
