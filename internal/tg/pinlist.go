package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
)

// A chat can pin more than one message. The banner knew one id - the newest -
// so in a channel with five pins four were unreachable and nothing said they
// existed. The list is what the bar needs to step through them.

// pinPageLimit is how many pins are asked for at once, and pinPageGuard is how
// many pages are read before the list is called incomplete. Telegram's own
// client steps through a handful; a chat with more pins than this is reported
// as an incomplete list rather than paged forever, so a chat with a thousand
// pins cannot hold a request open.
const (
	pinPageLimit = 100
	pinPageGuard = 10
)

// ErrPinsOffline is the answer when there is no signed-in session to ask.
var ErrPinsOffline = errors.New("Connect to Telegram before opening the pinned messages.")

// ErrPinsUnconfirmed is the answer when Telegram replied that nothing changed
// to a request that carried no previous list: nothing was learned, which is not
// the same as a chat with no pins.
var ErrPinsUnconfirmed = errors.New("Could not read the pinned messages. Try again.")

// PinList is a chat's pinned messages, as far as this call could read them.
type PinList struct {
	// IDs are the pinned message ids in the order Telegram answered with, which
	// is the search's order - not a chronology of when each pin was made. The
	// bar names a position in one answer, so the order only has to be stable
	// within it.
	IDs []int `json:"ids"`
	// Short, plain text already returned by the pin search. Never fetch a
	// history page, mark a pin read or persist a second copy for the banner.
	Previews map[int]string `json:"previews,omitempty"`
	// Total is how many pins Telegram said the chat has, when it said. A list
	// shorter than Total was cut off by the page guard.
	Total int `json:"total"`
	// Complete is true only when every pin the chat has was read.
	Complete bool `json:"complete"`
}

// pinListRPC is the one call the list needs. messages.search with the pinned
// filter is the method Telegram documents for reading a chat's pins, and it
// answers for both a megagroup and a channel.
type pinListRPC interface {
	MessagesSearch(context.Context, *tg.MessagesSearchRequest) (tg.MessagesMessagesClass, error)
}

// Pins answers the messages a chat pins, in the order Telegram answers with.
//
// The ids come back rather than whole messages: the bar draws the message it
// already has in the history, and the ones it does not have are fetched by the
// same around-history jump the banner already uses. That keeps this a list of
// ids and nothing else, and it means a pin whose message was deleted simply
// fails to land rather than disappearing from the list on a guess.
//
// Every row is checked against the chat that was asked and against Telegram's
// own pinned flag. The filter should only return pinned rows, so the flag is a
// cross-check rather than the filter - and a row that fails it is left out
// instead of being shown as a pin the chat does not have. A list that comes back
// shorter than Total says so, which is how a chat answering unmarked rows shows
// up rather than passing for a chat with fewer pins.
func (m *Manager) Pins(ctx context.Context, peerKey string) (PinList, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return PinList{}, ErrPinsOffline
	}
	return m.pins(ctx, client.API(), current, peerKey)
}

func (m *Manager) pins(ctx context.Context, api pinListRPC, current func() bool, key string) (PinList, error) {
	if !current() {
		return PinList{}, ErrPinsOffline
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return PinList{}, err
	}
	list := PinList{}
	seen := make(map[int]bool)
	before := 0
	for page := 0; page < pinPageGuard; page++ {
		if !current() {
			return PinList{}, ErrPinsOffline
		}
		result, err := api.MessagesSearch(ctx, &tg.MessagesSearchRequest{
			Peer:     peer,
			Q:        "",
			Filter:   &tg.InputMessagesFilterPinned{},
			Limit:    pinPageLimit,
			OffsetID: before,
		})
		if err != nil {
			return PinList{}, humanError(err)
		}
		if !current() {
			return PinList{}, ErrPinsOffline
		}
		if _, unchanged := result.(*tg.MessagesMessagesNotModified); unchanged {
			// A request that carried no previous list cannot be told "nothing
			// changed": the answer says nothing about what the chat pins.
			return PinList{}, ErrPinsUnconfirmed
		}
		if total, ok := pinTotal(result); ok {
			list.Total = total
		}
		ids, last, rows := pinIDs(result, key, seen, func(msg *tg.Message) {
			// Bound local visibility checks independently of the paging limit.
			if len(seen) > 12 || m.st == nil {
				return
			}
			preview := scheduledPreview(msg)
			if preview == "" {
				return
			}
			if hidden, err := m.st.ReplyPreviewHidden(ctx, key, msg.ID); err != nil || hidden {
				return
			}
			if list.Previews == nil {
				list.Previews = make(map[int]string)
			}
			list.Previews[msg.ID] = preview
		})
		if ctx.Err() != nil || !current() {
			return PinList{}, ErrPinsOffline
		}
		list.IDs = append(list.IDs, ids...)
		// A short page is the end of the list, and a page that does not move the
		// cursor is the end of what can be read: either way, stop rather than ask
		// the same question again. Rows are counted rather than admitted ids,
		// because a page of rows this chat did not pin is still a full page.
		if rows < pinPageLimit {
			list.Complete = list.Total == 0 || len(list.IDs) >= list.Total
			return list, nil
		}
		if last == 0 || last == before {
			return list, nil
		}
		before = last
	}
	// The guard stopped the walk: the list is what was read, and it is not all
	// of it. Complete stays false and Total says how many there are.
	return list, nil
}

// pinIDs reads the admitted ids out of one answer, the id to continue from, and
// how many rows the answer carried. A row is admitted only when it belongs to
// the chat that was asked, carries Telegram's pinned flag, has a usable id, and
// has not been seen on an earlier page.
func pinIDs(result tg.MessagesMessagesClass, key string, seen map[int]bool, preview func(*tg.Message)) (ids []int, last int, rows int) {
	var classes []tg.MessageClass
	switch page := result.(type) {
	case *tg.MessagesMessages:
		if page == nil {
			return nil, 0, 0
		}
		classes = page.Messages
	case *tg.MessagesMessagesSlice:
		if page == nil {
			return nil, 0, 0
		}
		classes = page.Messages
	case *tg.MessagesChannelMessages:
		if page == nil {
			return nil, 0, 0
		}
		classes = page.Messages
	default:
		return nil, 0, 0
	}
	rows = len(classes)
	ids = make([]int, 0, len(classes))
	for _, class := range classes {
		msg, ok := class.(*tg.Message)
		if !ok || msg == nil || msg.ID <= 0 || msg.ID > 1<<31-1 {
			continue
		}
		// The cursor is the last row of the page, which is the oldest message in
		// it: the search answers newest first, so continuing from the first row
		// would ask for the same page again.
		last = msg.ID
		if msgPeer, ok := PeerKey(msg.PeerID); !ok || msgPeer != key {
			continue
		}
		if !msg.Pinned || seen[msg.ID] {
			continue
		}
		seen[msg.ID] = true
		preview(msg)
		ids = append(ids, msg.ID)
	}
	return ids, last, rows
}

// pinTotal is how many messages the answer says the chat pins, when it says.
func pinTotal(result tg.MessagesMessagesClass) (int, bool) {
	switch page := result.(type) {
	case *tg.MessagesMessagesSlice:
		if page != nil {
			return page.Count, true
		}
	case *tg.MessagesChannelMessages:
		if page != nil {
			return page.Count, true
		}
	}
	return 0, false
}
