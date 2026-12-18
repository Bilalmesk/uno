package tg

import (
	"context"
	"errors"
	"math/rand"
	"strings"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

var (
	ErrMessageActionOffline     = errors.New("Connect to Telegram before changing this message.")
	ErrMessageActionStale       = errors.New("The selection changed. Reopen the chat before trying again.")
	ErrMessageActionUnconfirmed = errors.New("Could not confirm the result. Check the chat before trying again.")
)

// Do not retry a message action: Telegram may have applied it already.
type messageActionRPC interface {
	MessagesForwardMessages(context.Context, *tg.MessagesForwardMessagesRequest) (tg.UpdatesClass, error)
	MessagesEditMessage(context.Context, *tg.MessagesEditMessageRequest) (tg.UpdatesClass, error)
}

// ForwardMessages only uses Telegram's own forwarding operation. In particular,
// a protected message must never be reconstructed from cached text or media.
func (m *Manager) ForwardMessages(ctx context.Context, fromKey, toKey string, ids []int) ([]store.Message, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return nil, ErrMessageActionOffline
	}
	return m.forwardMessages(ctx, client.API(), current, fromKey, toKey, ids)
}

func (m *Manager) forwardMessages(ctx context.Context, api messageActionRPC, current func() bool, fromKey, toKey string, ids []int) ([]store.Message, error) {
	if !current() || fromKey == toKey || len(ids) == 0 || len(ids) > 100 {
		return nil, ErrMessageActionStale
	}
	from, err := m.inputPeer(fromKey)
	if err != nil || folderPeerKey(from, 0) != fromKey {
		return nil, ErrMessageActionStale
	}
	to, err := m.inputPeer(toKey)
	if err != nil || folderPeerKey(to, 0) != toKey {
		return nil, ErrMessageActionStale
	}
	random := make([]int64, len(ids))
	seen := make(map[int]bool, len(ids))
	for i, id := range ids {
		if id <= 0 || id > 1<<31-1 || seen[id] {
			return nil, ErrMessageActionStale
		}
		seen[id] = true
		msg, err := m.st.GetMessage(fromKey, id)
		if err != nil || msg.Deleted || msg.TTL > 0 || msg.MediaKind == "service" {
			return nil, ErrMessageActionStale
		}
		random[i] = rand.Int63()
	}
	epoch := m.st.CollectRefillEpoch()
	if !current() || ctx.Err() != nil {
		return nil, ErrMessageActionStale
	}
	result, err := api.MessagesForwardMessages(ctx, &tg.MessagesForwardMessagesRequest{FromPeer: from, ToPeer: to, ID: ids, RandomID: random})
	if err != nil {
		return nil, humanError(err)
	}
	if !current() || ctx.Err() != nil || result == nil {
		return nil, ErrMessageActionUnconfirmed
	}
	updates, users, chats := actionUpdates(result)
	messages := forwardedMessages(updates, toKey, random)
	out := make([]store.Message, 0, len(messages))
	if len(messages) != len(ids) {
		// Telegram may deliver the new messages separately. Never invent message
		// IDs, or mistake a concurrent message for a copy of the selection.
		return nil, ErrMessageActionUnconfirmed
	}
	m.absorbEntities(users, chats)
	for _, msg := range messages {
		if !current() {
			return nil, ErrMessageActionUnconfirmed
		}
		sm := m.messageForCache(toKey, msg)
		ok, err := m.st.ApplyRefillIfCurrent(epoch, func(write func(store.Message) error) error { return write(sm) })
		if err != nil || !ok {
			continue
		}
		cached, err := m.st.GetMessage(toKey, msg.ID)
		if err != nil || cached.Deleted {
			continue
		}
		out = append(out, cached)
		_ = m.st.TouchDialog(toKey, cached.MsgID, cached.TS, 0)
	}
	if !current() || ctx.Err() != nil || len(out) != len(ids) {
		return nil, ErrMessageActionUnconfirmed
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialogs"})
	}
	return out, nil
}

func actionUpdates(result tg.UpdatesClass) ([]tg.UpdateClass, []tg.UserClass, []tg.ChatClass) {
	switch u := result.(type) {
	case *tg.Updates:
		return u.Updates, u.Users, u.Chats
	case *tg.UpdatesCombined:
		return u.Updates, u.Users, u.Chats
	case *tg.UpdateShort:
		return []tg.UpdateClass{u.Update}, nil, nil
	}
	return nil, nil, nil
}

// updateMessageID may come after its updateNewChannelMessage. Join them by
// random_id, never by update order or a numeric message ID from another peer.
func forwardedMessages(updates []tg.UpdateClass, key string, random []int64) []*tg.Message {
	ids := make(map[int64]int)
	byID := make(map[int]*tg.Message)
	channel := strings.HasPrefix(key, "channel:")
	for _, update := range updates {
		var raw tg.MessageClass
		switch u := update.(type) {
		case *tg.UpdateMessageID:
			if prior, exists := ids[u.RandomID]; exists && prior != u.ID {
				return nil
			}
			ids[u.RandomID] = u.ID
			continue
		case *tg.UpdateNewMessage:
			if !channel {
				raw = u.Message
			}
		case *tg.UpdateNewChannelMessage:
			if channel {
				raw = u.Message
			}
		}
		msg, ok := raw.(*tg.Message)
		if !ok || msg == nil || msg.ID <= 0 {
			continue
		}
		if actual, ok := PeerKey(msg.PeerID); !ok || actual != key {
			continue
		}
		byID[msg.ID] = msg
	}
	// Another session can forward to the same destination concurrently;
	// even a single outgoing forward is not proof without updateMessageID.
	var out []*tg.Message
	for _, nonce := range random {
		id := ids[nonce]
		if msg := byID[id]; msg != nil {
			out = append(out, msg)
			delete(byID, id)
		}
	}
	return out
}

// EditMessage accepts only the edit for this exact peer and message. It never
// fabricates a timestamp, a replacement message or a copy of stale entities.
func (m *Manager) EditMessage(ctx context.Context, key string, id int, text string) (store.Message, error) {
	// Length always applies. Whether the text may be empty depends on what is
	// being edited, which is only known once the original is loaded: a media
	// message's text is its caption, and clearing a caption is a real edit.
	if err := ValidMessageLength(text); err != nil {
		return store.Message{}, err
	}
	client, current := m.linkReadSession(ctx)
	if !current() {
		return store.Message{}, ErrMessageActionOffline
	}
	return m.editMessage(ctx, client.API(), current, key, id, text)
}

func (m *Manager) editMessage(ctx context.Context, api messageActionRPC, current func() bool, key string, id int, text string) (store.Message, error) {
	var empty store.Message
	if !current() || id <= 0 || id > 1<<31-1 {
		return empty, ErrMessageActionStale
	}
	peer, err := m.inputPeer(key)
	if err != nil || folderPeerKey(peer, 0) != key {
		return empty, ErrMessageActionStale
	}
	original, err := m.st.GetMessage(key, id)
	if err != nil || original.Deleted || !original.Out || original.TTL > 0 {
		return empty, ErrMessageActionStale
	}
	if strings.TrimSpace(text) == "" && original.MediaKind == "" {
		return empty, ErrMessageEmpty
	}
	epoch := m.st.CollectRefillEpoch()
	if !current() || ctx.Err() != nil {
		return empty, ErrMessageActionStale
	}
	request := &tg.MessagesEditMessageRequest{Peer: peer, ID: id}
	request.SetMessage(text)
	result, err := api.MessagesEditMessage(ctx, request)
	if err != nil {
		return empty, humanError(err)
	}
	if !current() || ctx.Err() != nil {
		return empty, ErrMessageActionUnconfirmed
	}
	updates, _, _ := actionUpdates(result)
	_, channel := peer.(*tg.InputPeerChannel)
	for _, update := range updates {
		var raw tg.MessageClass
		switch u := update.(type) {
		case *tg.UpdateEditMessage:
			if !channel {
				raw = u.Message
			}
		case *tg.UpdateEditChannelMessage:
			if channel {
				raw = u.Message
			}
		}
		msg, ok := raw.(*tg.Message)
		if !ok || msg == nil || msg.ID != id || !msg.Out || msg.Message != text {
			continue
		}
		if actual, ok := PeerKey(msg.PeerID); !ok || actual != key {
			continue
		}
		sm := m.messageForCache(key, msg)
		applied, err := m.st.ApplyRefillIfCurrent(epoch, func(write func(store.Message) error) error {
			prev, err := m.st.GetMessage(key, id)
			if err != nil || prev.Deleted || prev.EditTS > sm.EditTS || !current() {
				return ErrMessageActionUnconfirmed
			}
			return write(sm)
		})
		if err != nil || !applied || !current() {
			return empty, ErrMessageActionUnconfirmed
		}
		if saved, err := m.st.GetMessage(key, id); err == nil && !saved.Deleted && saved.Text == text && current() {
			return saved, nil
		}
		break
	}
	return empty, ErrMessageActionUnconfirmed
}
