package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// ErrProtectionUnavailable reports that the app could not get an answer about
// whether a message may leave it. It withholds: not knowing is never permission.
var ErrProtectionUnavailable = errors.New("The app could not confirm that this message may be copied. Try again.")

// messageProtection is the one place that decides what Telegram's own answer
// means for a message in a chat. Two things protect a message and both are
// checked here rather than beside each other:
//
//   - the message's own no-forward flag, and a media timer, which make the
//     content one-shot or non-exportable in Telegram's own terms;
//   - the chat's protection, which for a channel or group is its Noforwards
//     flag and for a private dialog is the pair of flags on userFull, because
//     Telegram puts it there rather than on the individual message.
//
// Every path that exports something - saving a video, copying text or a picture
// - asks this, so there is one answer and it cannot drift between them.
func messageProtection(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, msg *tg.Message, chats []tg.ChatClass, selfID int64) error {
	if err := messageLevelProtection(msg); err != nil {
		return err
	}
	return verifyVideoChat(ctx, api, peer, chats, selfID)
}

// messageFlagProtection answers only what the message itself says about being
// copied. It is separate from the chat's proof because a caller with its own
// established order for the two - saving a video asks the message, then the
// media, then the document's identity, and only then the chat - has to be able
// to keep that order rather than have it decided here.
func messageFlagProtection(msg *tg.Message) error {
	if msg == nil {
		return ErrProtectionUnavailable
	}
	if msg.Noforwards || msg.TTLPeriod != 0 {
		return ErrVideoSaveProtected
	}
	return nil
}

// mediaTimerProtection answers for the attachment's own timer, which makes a
// one-time picture or document non-exportable whatever the chat says.
func mediaTimerProtection(media tg.MessageMediaClass) error {
	switch m := media.(type) {
	case *tg.MessageMediaDocument:
		if m != nil && m.TTLSeconds != 0 {
			return ErrVideoSaveProtected
		}
	case *tg.MessageMediaPhoto:
		if m != nil && m.TTLSeconds != 0 {
			return ErrVideoSaveProtected
		}
	}
	return nil
}

// messageLevelProtection is everything the message says on its own, without
// asking the chat anything: the flag, the message timer, the media timer.
func messageLevelProtection(msg *tg.Message) error {
	if err := messageFlagProtection(msg); err != nil {
		return err
	}
	return mediaTimerProtection(msg.Media)
}

// ProtectionOf answers, for the page, whether a message may leave the app.
func (m *Manager) ProtectionOf(ctx context.Context, peerKey string, id int) (store.Protection, error) {
	states, err := m.ProtectionOfEach(ctx, peerKey, []int{id})
	if err != nil {
		return store.ProtectionUnknown, err
	}
	if state, ok := states[id]; ok {
		return state, nil
	}
	return store.ProtectionUnknown, ErrProtectionUnavailable
}

// ProtectionOfEach answers for several messages of one chat, in one round trip,
// because a selection copies as one action and asking per message would make a
// long selection a queue of Telegram calls.
//
// It asks Telegram rather than trusting the cache: a row that has never been
// answered is unknown, and a chat's protection can change after a message was
// cached. The answers are written back, so the next question is cheap. The chat
// is asked once for the whole set, since the chat's protection is the same fact
// for every message in it.
func (m *Manager) ProtectionOfEach(ctx context.Context, peerKey string, ids []int) (map[int]store.Protection, error) {
	if m == nil || len(ids) == 0 {
		return nil, ErrProtectionUnavailable
	}
	// The client and the account are read under the lock that changes them, and
	// compared again before the answer is used: an account switch while the
	// request is out makes this answer belong to someone else's session.
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady && m.self != nil && m.self.ID != 0
	m.mu.Unlock()
	if client == nil || client.API() == nil || !ready {
		return nil, ErrProtectionUnavailable
	}
	api := client.API()
	peer, err := m.inputPeer(peerKey)
	if err != nil {
		return nil, ErrProtectionUnavailable
	}
	requested := make(map[int]bool, len(ids))
	asked := make([]tg.InputMessageClass, 0, len(ids))
	for _, id := range ids {
		if id <= 0 || requested[id] {
			continue
		}
		requested[id] = true
		asked = append(asked, &tg.InputMessageID{ID: id})
	}
	if len(asked) == 0 {
		return nil, ErrProtectionUnavailable
	}
	var reply tg.MessagesMessagesClass
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}, ID: asked,
		})
	default:
		reply, err = api.MessagesGetMessages(ctx, asked)
	}
	if err != nil {
		return nil, ErrProtectionUnavailable
	}
	messages, _, chats := unpackMessages(reply)
	// What the message says on its own first, and the chat's proof after: a
	// message the chat protects is protected whatever its own flag says, and a
	// chat that cannot be proved makes the whole answer unknown rather than
	// allowed.
	states := make(map[int]store.Protection, len(messages))
	for _, msg := range messages {
		if msg == nil || !requested[msg.ID] {
			continue
		}
		actual, ok := PeerKey(msg.PeerID)
		if !ok || actual != peerKey {
			continue
		}
		if err := messageLevelProtection(msg); err != nil {
			if errors.Is(err, ErrVideoSaveProtected) {
				states[msg.ID] = store.ProtectionProtected
				continue
			}
			continue // unknown, and left out
		}
		states[msg.ID] = store.ProtectionAllowed
	}
	if len(states) > 0 {
		selfID := self.ID
		switch err := verifyVideoChat(ctx, api, peer, chats, selfID); {
		case err == nil:
		case errors.Is(err, ErrVideoSaveProtected):
			for id := range states {
				states[id] = store.ProtectionProtected
			}
		default:
			// The chat could not be proved, so nothing in it is known to be
			// allowed. Unknown withholds.
			return nil, ErrProtectionUnavailable
		}
	}
	m.mu.Lock()
	current := ctx.Err() == nil && m.client == client && m.self == self && m.state == StateReady
	m.mu.Unlock()
	if !current {
		return nil, ErrProtectionUnavailable
	}
	for id, state := range states {
		if _, err := m.st.SetMessageProtection(peerKey, id, state); err != nil {
			// The answer is still true; the cache is only where it is kept.
			continue
		}
	}
	return states, nil
}
