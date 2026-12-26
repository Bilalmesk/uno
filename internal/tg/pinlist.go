package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
)

// A chat can pin more than one message. The banner knew one id - the newest -
// so in a channel with five pins four were unreachable and nothing said they
// existed. The list is what the bar needs to step through them.

// pinPageLimit is how many pins are asked for at once. Telegram's own client
// steps through a handful, and a chat with more pins than this is answered by
// the next page rather than by a bigger request.
const pinPageLimit = 100

// ErrPinsOffline is the answer when there is no signed-in session to ask.
var ErrPinsOffline = errors.New("Connect to Telegram before opening the pinned messages.")

// pinListRPC is the one call the list needs. messages.search with the pinned
// filter is the method Telegram documents for reading a chat's pins, and it
// answers for both a megagroup and a channel.
type pinListRPC interface {
	MessagesSearch(context.Context, *tg.MessagesSearchRequest) (tg.MessagesMessagesClass, error)
}

// Pins answers the ids a chat pins, newest pin first.
//
// The ids come back rather than whole messages: the bar draws the message it
// already has in the history, and the ones it does not have are fetched by the
// same around-history jump the banner already uses. That keeps this a list of
// ids and nothing else, and it means a pin whose message was deleted simply
// fails to land rather than disappearing from the list on a guess.
func (m *Manager) Pins(ctx context.Context, peerKey string) ([]int, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return nil, ErrPinsOffline
	}
	return m.pins(ctx, client.API(), current, peerKey)
}

func (m *Manager) pins(ctx context.Context, api pinListRPC, current func() bool, key string) ([]int, error) {
	if !current() {
		return nil, ErrPinsOffline
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return nil, err
	}
	if !current() {
		return nil, ErrPinsOffline
	}
	result, err := api.MessagesSearch(ctx, &tg.MessagesSearchRequest{
		Peer:   peer,
		Q:      "",
		Filter: &tg.InputMessagesFilterPinned{},
		Limit:  pinPageLimit,
	})
	if err != nil {
		return nil, humanError(err)
	}
	if !current() {
		return nil, ErrPinsOffline
	}
	return pinIDs(result), nil
}

// pinIDs reads the ids out of a search answer, in the order Telegram sent them,
// which is the order the pins were made in, newest first. Anything that is not
// a message - an empty placeholder, a service row Telegram sends without a body
// - is left out, because the bar can only step to a message it can open.
func pinIDs(result tg.MessagesMessagesClass) []int {
	var classes []tg.MessageClass
	switch page := result.(type) {
	case *tg.MessagesMessages:
		if page == nil {
			return nil
		}
		classes = page.Messages
	case *tg.MessagesMessagesSlice:
		if page == nil {
			return nil
		}
		classes = page.Messages
	case *tg.MessagesChannelMessages:
		if page == nil {
			return nil
		}
		classes = page.Messages
	default:
		// MessagesMessagesNotModified carries no rows: the list is unchanged, and the
		// caller already has what it asked for.
		return nil
	}
	ids := make([]int, 0, len(classes))
	for _, class := range classes {
		msg, ok := class.(*tg.Message)
		if !ok || msg == nil || msg.ID <= 0 {
			continue
		}
		ids = append(ids, msg.ID)
	}
	return ids
}
