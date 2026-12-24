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
	if msg == nil {
		return ErrProtectionUnavailable
	}
	if msg.Noforwards || msg.TTLPeriod != 0 {
		return ErrVideoSaveProtected
	}
	if media, ok := msg.Media.(*tg.MessageMediaDocument); ok && media != nil && media.TTLSeconds != 0 {
		return ErrVideoSaveProtected
	}
	if media, ok := msg.Media.(*tg.MessageMediaPhoto); ok && media != nil && media.TTLSeconds != 0 {
		return ErrVideoSaveProtected
	}
	return verifyVideoChat(ctx, api, peer, chats, selfID)
}

// ProtectionOf answers, for the page, whether a message may leave the app. It
// asks Telegram rather than trusting the cache, because a row that has never
// been answered is unknown and unknown withholds - and because a chat's
// protection can change after the message was cached. The answer is written
// back, so the next question about the same message is cheap.
func (m *Manager) ProtectionOf(ctx context.Context, peerKey string, id int) (store.Protection, error) {
	if m == nil || m.client == nil || m.client.API() == nil {
		return store.ProtectionUnknown, ErrProtectionUnavailable
	}
	api := m.client.API()
	selfID := int64(0)
	if m.self != nil {
		selfID = m.self.ID
	}
	peer, err := m.inputPeer(peerKey)
	if err != nil {
		return store.ProtectionUnknown, ErrProtectionUnavailable
	}
	ids := []tg.InputMessageClass{&tg.InputMessageID{ID: id}}
	var reply tg.MessagesMessagesClass
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}, ID: ids,
		})
	default:
		reply, err = api.MessagesGetMessages(ctx, ids)
	}
	if err != nil {
		return store.ProtectionUnknown, ErrProtectionUnavailable
	}
	messages, _, chats := unpackMessages(reply)
	for _, msg := range messages {
		if msg == nil || msg.ID != id {
			continue
		}
		actual, ok := PeerKey(msg.PeerID)
		if !ok || actual != peerKey {
			continue
		}
		state := store.ProtectionAllowed
		if err := messageProtection(ctx, api, peer, msg, chats, selfID); err != nil {
			if errors.Is(err, ErrVideoSaveProtected) {
				state = store.ProtectionProtected
			} else {
				return store.ProtectionUnknown, ErrProtectionUnavailable
			}
		}
		if cached, err := m.st.GetMessage(peerKey, id); err == nil {
			cached.Noforwards = state
			if err := m.st.UpsertMessage(cached); err != nil {
				return state, nil
			}
		}
		return state, nil
	}
	return store.ProtectionUnknown, ErrProtectionUnavailable
}
