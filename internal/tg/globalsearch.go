package tg

import (
	"context"
	"strconv"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Searching for a message on Telegram's side is the third search this build
// has, and it exists because the first one cannot answer the question people
// actually ask. Local search reads what is cached; it finds a message only if
// the chat was opened and the history reached it. The public directory finds
// people, groups and channels by name. Neither of them answers "where was that
// message", and until this file the app had no answer at all.
//
// messages.searchGlobal is the call that does, and it is deliberately not
// messages.search with an empty peer: that one stops at private chats and basic
// groups and never looks inside a channel, which is the case someone notices
// first - the post they half remember was in a channel. The filter is the empty
// one, so the answer is every kind of message rather than only text.
//
// Two properties are structural rather than a matter of care, the same way they
// are in search.go:
//
//  1. This interface holds no write. No read-history, join, import or send
//     method appears in it, so a search that tried to change the account would
//     not compile.
//  2. One query at a time. A new search cancels the one in flight, so typing
//     does not spend the account's rate limit on answers nobody is waiting for.
type globalSearchRPC interface {
	MessagesSearchGlobal(context.Context, *tg.MessagesSearchGlobalRequest) (tg.MessagesMessagesClass, error)
}

// globalSearchLimit is one page. Telegram caps the method per request; 20 is
// one screen, the same size the directory page uses.
const globalSearchLimit = 20

// GlobalSearch is one answer from Telegram's own index of this account's chats.
//
// It is a page, not a result set. searchGlobal pages with an offset rate and an
// offset peer, and this build asks for the first page only: the fields below say
// what the page is rather than pretending it is everything. Truncated is set
// when Telegram returned a full page, which is the only honest signal it gives
// that more exists.
type GlobalSearch struct {
	// Query is the text this answer is for, so a late reply can be recognised
	// as stale by the page that asked for it.
	Query string `json:"query"`
	// Hits are the rows, newest first, in Telegram's order.
	Hits []store.SearchHit `json:"hits"`
	// Truncated says the page came back full, so there is more behind it.
	Truncated bool `json:"truncated,omitempty"`
	// Hidden counts matches that cannot be drawn: a message with no text to
	// show, or one whose chat Telegram did not include. Counted rather than
	// dropped, because a silent drop and a search that missed look the same.
	Hidden int `json:"hidden,omitempty"`
}

// SearchEverywhere asks Telegram for messages matching the query across every
// chat, group and channel this account is in. It is called only when a person
// asks for that group of the search, never on a keystroke by itself.
func (m *Manager) SearchEverywhere(ctx context.Context, query string) (GlobalSearch, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		// An empty answer is an empty list, never a null: the page reads the
		// array, and null is not an array.
		return GlobalSearch{Query: q, Hits: []store.SearchHit{}}, nil
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return GlobalSearch{}, ErrPublicSearchOffline
	}
	ctx, release := m.beginEverywhereSearch(ctx)
	defer release()
	result, err := m.searchEverywhere(ctx, client.API(), q, current)
	if err != nil {
		// humanError turns a flood wait into the typed wait the page shows as a
		// countdown with the number Telegram gave, instead of a raw error.
		return GlobalSearch{}, humanError(err)
	}
	return result, nil
}

// beginEverywhereSearch cancels the query in flight and hands back a context
// for this one. The generation counter is what stops a cancelled older call
// from clearing the cancel of the search that replaced it.
func (m *Manager) beginEverywhereSearch(ctx context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(ctx)
	m.everywhereMu.Lock()
	previous := m.everywhereCancel
	m.everywhereGen++
	gen := m.everywhereGen
	m.everywhereCancel = cancel
	m.everywhereMu.Unlock()
	if previous != nil {
		previous()
	}
	return ctx, func() {
		cancel()
		m.everywhereMu.Lock()
		if m.everywhereGen == gen {
			m.everywhereCancel = nil
		}
		m.everywhereMu.Unlock()
	}
}

func (m *Manager) searchEverywhere(ctx context.Context, rpc globalSearchRPC, query string,
	current func() bool,
) (GlobalSearch, error) {
	// The trim happens here, at the layer that talks to the network, not only in
	// the exported wrapper: a blank query is not a query, and sending one spends
	// the account's rate limit on a search for nothing. The test that caught
	// this called this function directly, which is the call path a future caller
	// inside the package would take too.
	query = strings.TrimSpace(query)
	if query == "" {
		return GlobalSearch{Query: "", Hits: []store.SearchHit{}}, nil
	}
	live := func() bool {
		if ctx.Err() != nil {
			return false
		}
		return current == nil || current()
	}
	if !live() {
		return GlobalSearch{}, context.Canceled
	}
	res, err := rpc.MessagesSearchGlobal(ctx, &tg.MessagesSearchGlobalRequest{
		Q: query,
		// The empty filter is every kind of message. Leaving the field unset
		// would put a zero where Telegram expects a constructor.
		Filter: &tg.InputMessagesFilterEmpty{},
		// The first page starts at the top: offset rate zero and an empty peer
		// is the documented way to say "no offset yet", not a peer to search.
		OffsetPeer: &tg.InputPeerEmpty{},
		Limit:      globalSearchLimit,
	})
	if !live() {
		// A retired or cancelled query must not supply rows: the page that
		// asked is gone, and its replacement is what the person is reading.
		return GlobalSearch{}, context.Canceled
	}
	if err != nil {
		return GlobalSearch{}, err
	}
	messages, users, chats := unpackMessages(res)
	result := GlobalSearch{Query: query, Hits: make([]store.SearchHit, 0, len(messages))}
	titles := searchTitles(users, chats)
	seen := make(map[string]bool, len(messages))
	for _, msg := range messages {
		if msg == nil {
			continue
		}
		peerKey, ok := PeerKey(msg.PeerID)
		if !ok {
			// Telegram named a chat this build cannot address. Drawing the row
			// would offer a click that cannot open anything.
			result.Hidden++
			continue
		}
		if strings.TrimSpace(msg.Message) == "" {
			// A photo or a file matched on something other than its text. The
			// row would be blank, which reads as a broken search.
			result.Hidden++
			continue
		}
		key := peerKey + "|" + strconv.Itoa(msg.ID)
		if seen[key] {
			continue
		}
		seen[key] = true
		hit := store.SearchHit{
			Message: store.Message{
				PeerKey:   peerKey,
				MsgID:     msg.ID,
				TS:        int64(msg.Date),
				Text:      msg.Message,
				Entities:  entitiesToJSON(msg.Entities),
				Out:       msg.Out,
				MediaKind: "",
			},
			Title: titles[peerKey],
		}
		if sender, ok := PeerKey(msg.FromID); ok {
			hit.SenderKey = sender
		}
		result.Hits = append(result.Hits, hit)
	}
	// The page is full when Telegram returned a full page, not when the rows
	// survived: a hidden row does not mean the list ended there.
	result.Truncated = len(messages) >= globalSearchLimit
	return result, nil
}

// searchTitles names the peers a page mentions. It reads only what Telegram
// sent with the answer: a search does not cache strangers, so a chat that is
// not in the local list is still named from this page and nothing is written.
func searchTitles(users []tg.UserClass, chats []tg.ChatClass) map[string]string {
	titles := make(map[string]string, len(users)+len(chats))
	for _, raw := range chats {
		switch c := raw.(type) {
		case *tg.Channel:
			if c != nil {
				titles["channel:"+strconv.FormatInt(c.ID, 10)] = c.Title
			}
		case *tg.Chat:
			if c != nil {
				titles["chat:"+strconv.FormatInt(c.ID, 10)] = c.Title
			}
		}
	}
	for _, raw := range users {
		if u, ok := raw.(*tg.User); ok && u != nil {
			name := strings.TrimSpace(u.FirstName + " " + u.LastName)
			if name == "" {
				name = u.Username
			}
			titles["user:"+strconv.FormatInt(u.ID, 10)] = name
		}
	}
	return titles
}
