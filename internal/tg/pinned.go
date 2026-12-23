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

// pinGate serializes the banner writes for one chat. The manager mutex is the
// wrong tool for it: the store waits out its busy timeout, and holding mu across
// a write stalls every caller for as long as that takes. What does have to keep
// its order is two authoritative pin writes for the same chat, because a pin
// write is unconditional by design and the store is the source of truth - so
// each chat gets a lock of its own, and the map holds one only while somebody is
// writing.
type pinGate struct {
	tail chan struct{} // admission order, guarded by mu
	refs int
}

// withPinGate runs one commit under the gate for key. Never acquire a gate
// while holding mu; a gated callback may briefly take mu for session/ticket
// validation, but never holds mu across a store read/write or network request.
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
	previous := gate.tail
	done := make(chan struct{})
	gate.tail = done
	gate.refs++
	m.mu.Unlock()
	// Taking a mutex after dropping mu does not guarantee admission order.
	// Chain completions so a later update cannot take an earlier one's turn.
	if previous != nil {
		<-previous
	}
	defer func() {
		close(done)
		m.mu.Lock()
		gate.refs--
		if gate.refs == 0 {
			delete(m.pinGates, key)
		}
		m.mu.Unlock()
	}()
	m.pinCommitBarrier.RLock()
	defer m.pinCommitBarrier.RUnlock()
	return write()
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
	session := m.pinSession()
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
	if result == nil || !current() || m.handleRawUpdates(context.WithValue(ctx, pinSessionKey{}, session), result) != nil {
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

// pinSession captures the exact run, client, identity and state of an update.
// Compare again after waiting for the commit gate, not before it.
type pinSessionKey struct{}

type pinSession struct {
	client *telegram.Client
	self   *Self
	state  State
	run    context.Context
	epoch  uint64
}

func (m *Manager) pinSession() pinSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	return pinSession{client: m.client, self: m.self, state: m.state, run: m.runContext, epoch: m.pinEpoch}
}

// Called with mu held. Tests may use a manager without a running client;
// production updates carry the run context, which is retired on stop.
func (m *Manager) pinSessionCurrentLocked(ctx context.Context, session pinSession) bool {
	return ctx.Err() == nil && m.logoutCleanup == 0 && m.pinEpoch == session.epoch &&
		m.client == session.client && m.self == session.self && m.state == session.state &&
		m.runContext == session.run && (session.run == nil || session.run.Err() == nil)
}

func (m *Manager) applyPinUpdate(ctx context.Context, key string, pinned bool, ids []int) error {
	session, bound := ctx.Value(pinSessionKey{}).(pinSession)
	if !bound {
		session = m.pinSession()
	}
	if pinned {
		id := 0
		for _, candidate := range ids {
			if candidate > id && candidate <= 1<<31-1 {
				id = candidate
			}
		}
		if id == 0 {
			return nil
		}
		return m.withPinGate(key, func() error {
			return m.commitPositivePin(ctx, session, key, id)
		})
	}

	// Establish the observed banner and ticket under the same gate as positive
	// updates. A re-pin can supersede a lookup while the network request runs,
	// but cannot slip in between its final validation and database write.
	var observed int
	var ticket *int
	err := m.withPinGate(key, func() error {
		m.mu.Lock()
		current := m.pinSessionCurrentLocked(ctx, session)
		m.mu.Unlock()
		if !current {
			return nil
		}
		var err error
		observed, err = m.st.DialogPinIfListed(key, ids)
		if err != nil || observed == 0 {
			return err
		}
		m.mu.Lock()
		if !m.pinSessionCurrentLocked(ctx, session) {
			m.mu.Unlock()
			return nil
		}
		// Saved Messages keeps its prior semantics. A private peer uses
		// the same verified lookup, ticket and commit gate as a group.
		if session.self != nil && key == fmt.Sprintf("user:%d", session.self.ID) {
			delete(m.pinLookups, key)
			m.mu.Unlock()
			return m.commitPinReplacement(ctx, session, key, observed, 0)
		}
		if m.pinSource == nil && (m.client == nil || m.self == nil || m.state != StateReady) {
			m.mu.Unlock()
			return nil
		}
		if m.pinLookups == nil {
			m.pinLookups = make(map[string]*int)
		}
		ticket = new(int)
		m.pinLookups[key] = ticket
		m.mu.Unlock()
		return nil
	})
	if err != nil || ticket == nil {
		return err
	}
	// No pin gate or lifecycle barrier held during the network lookup.
	askCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	value, known := m.pinnedFromChat(askCtx, session.client, key)
	withinDeadline := askCtx.Err() == nil
	cancel()
	return m.finishPinLookup(ctx, session, key, ticket, observed, value, known && withinDeadline)
}

// commitPositivePin runs only inside the peer gate and pinCommitBarrier.
// Invalidate even a same-id re-pin before writing; publish before releasing
// the gate so a newer write cannot overtake the previous event.
func (m *Manager) commitPositivePin(ctx context.Context, session pinSession, key string, id int) error {
	m.mu.Lock()
	if !m.pinSessionCurrentLocked(ctx, session) {
		m.mu.Unlock()
		return nil
	}
	delete(m.pinLookups, key)
	m.mu.Unlock()
	if err := m.st.SetDialogPinnedMessage(key, id); err != nil {
		return err
	}
	m.publishCurrentPin(ctx, session, key, id)
	return nil
}

func (m *Manager) finishPinLookup(ctx context.Context, session pinSession, key string, ticket *int, observed, value int, known bool) error {
	return m.withPinGate(key, func() error {
		m.mu.Lock()
		if m.pinLookups[key] != ticket {
			m.mu.Unlock()
			return nil
		}
		delete(m.pinLookups, key)
		current := m.pinSessionCurrentLocked(ctx, session)
		m.mu.Unlock()
		if !current || !known || value < 0 || value > 1<<31-1 {
			return nil
		}
		return m.commitPinReplacement(ctx, session, key, observed, value)
	})
}

// Only called under the peer gate and lifecycle read lock. The store CAS
// protects a different observed banner written by a non-pin cache path.
func (m *Manager) commitPinReplacement(ctx context.Context, session pinSession, key string, observed, remaining int) error {
	written, err := m.st.CompareDialogPin(key, observed, remaining)
	if err == nil && written {
		m.publishCurrentPin(ctx, session, key, remaining)
	}
	return err
}

func (m *Manager) publishCurrentPin(ctx context.Context, session pinSession, key string, id int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pinSessionCurrentLocked(ctx, session) {
		m.publishDialogPin(key, id)
	}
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
