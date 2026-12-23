package tg

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// The public directory is a different thing from the search this build already
// does, and the difference decides the shape of this file.
//
// Local search reads the messages this account has cached. The directory is
// contacts.search: users, groups and channels matched by name or username, with
// small caps and its own per-account rate limit. It is not full-text search over
// channels the account has not joined - Telegram has no such call for a client -
// so a public result can be opened, previewed and joined, but its posts are not
// searchable from here.
//
// Two rules follow, and both are structural rather than a matter of care:
//
//  1. Nothing in this file writes. The interface below is the whole of what a
//     search may do with the network, and it holds no join, import, invite or
//     read-history method, so a search that tried to subscribe the account
//     would not compile. Opening a result goes through the link flow, which
//     previews without joining, and joining is JoinChannel's job alone.
//  2. One query at a time. A new search cancels the one in flight, so typing
//     does not spend the account's rate limit on answers nobody waits for.
type publicSearchRPC interface {
	ContactsSearch(context.Context, *tg.ContactsSearchRequest) (*tg.ContactsFound, error)
	ContactsResolveUsername(context.Context, *tg.ContactsResolveUsernameRequest) (*tg.ContactsResolvedPeer, error)
}

// publicSearchLimit is what one directory query asks for. Telegram caps this
// per method; 20 is one screen and keeps a single query small.
const publicSearchLimit = 20

// PublicPeer is one directory hit. It carries no access hash on purpose: a
// search does not cache strangers, so opening a result resolves the peer again
// through the link flow. That is also what makes a reassigned username safe -
// the preview shows what the username is now, never what it was when the list
// was drawn.
type PublicPeer struct {
	// Kind is "channel", "group" or "user", the same words the chat list uses.
	Kind string `json:"kind"`
	// ID is Telegram's own id for the peer, stable per account and type.
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Username string `json:"username,omitempty"`
	Members  int    `json:"members,omitempty"`
	Verified bool   `json:"verified,omitempty"`
	Bot      bool   `json:"bot,omitempty"`
	// InChats says this account already has the peer in its chat list. It is
	// read from the cached dialog list, so it costs no request.
	InChats bool `json:"in_chats"`
	// Joinable is Telegram's own membership signal for a public channel this
	// account is not in. Reading the directory never changes it.
	Joinable bool `json:"joinable"`
	// JoinRequest says the channel only admits people an admin approves.
	JoinRequest bool `json:"join_request,omitempty"`
	// Scam, Fake and Restricted are Telegram's own marks on the peer. A
	// directory row is a stranger's channel with a title, a username and a
	// member count, and a channel impersonating a real one looks identical
	// without them: the marks are the only thing that says otherwise.
	Scam       bool `json:"scam,omitempty"`
	Fake       bool `json:"fake,omitempty"`
	Restricted bool `json:"restricted,omitempty"`
}

// PublicSearch is one answer from the directory, kept in its own group. The page
// does not mix it with local results: an empty group has to mean "nothing
// matched that name", not "search is broken".
type PublicSearch struct {
	// Query is the text this answer is for, so a late reply can be recognised
	// as stale by the page that asked.
	Query string `json:"query"`
	// Exact is the username lookup when the query was one. Telegram usernames
	// can be reassigned, so it is its own row: it is what the account would open
	// right now, not what an earlier list said.
	Exact *PublicPeer `json:"exact,omitempty"`
	// Results are name matches in Telegram's order, deduped by kind and id so
	// the same peer cannot appear twice.
	Results []PublicPeer `json:"results"`
	// Hidden counts matches that cannot be shown because they have no public
	// username and are not already in the chat list, so there would be nothing
	// to open. Reported rather than dropped silently.
	Hidden int `json:"hidden"`
	// Truncated says the page we asked for came back full, so there is more
	// behind it. contacts.search has no offset and no total, which makes that
	// the only honest signal available. It is deliberately not set for Hidden:
	// those matches are counted in their own field and the page already says
	// so, and calling that "the first N" would claim a cut that never happened.
	Truncated bool `json:"truncated,omitempty"`
}

// SearchPublic asks the directory for users, groups and channels matching the
// query. It is called only when a person asks for the public group of the
// search, never on a keystroke by itself.
// ErrPublicSearchOffline says the account is not connected, which the page
// answers with a sentence of its own rather than whatever the transport said.
var ErrPublicSearchOffline = errors.New("Telegram is not connected yet. Try again in a moment.")

func (m *Manager) SearchPublic(ctx context.Context, query string) (PublicSearch, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		// An empty answer is an empty list, never a null: the page reads the
		// array, and null is not an array.
		return PublicSearch{Query: q, Results: []PublicPeer{}}, nil
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return PublicSearch{}, ErrPublicSearchOffline
	}
	ctx, release := m.beginPublicSearch(ctx)
	defer release()
	result, err := m.searchPublic(ctx, client.API(), q, current)
	if err != nil {
		// humanError turns a flood wait into the typed wait the page shows as a
		// countdown with the number Telegram gave, instead of a raw error.
		return PublicSearch{}, humanError(err)
	}
	return result, nil
}

// beginPublicSearch cancels the directory query in flight and hands back a
// context for this one. The generation counter is what stops a cancelled older
// call from clearing the cancel of the search that replaced it.
func (m *Manager) beginPublicSearch(ctx context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(ctx)
	m.publicSearchMu.Lock()
	previous := m.publicSearchCancel
	m.publicSearchGen++
	gen := m.publicSearchGen
	m.publicSearchCancel = cancel
	m.publicSearchMu.Unlock()
	if previous != nil {
		previous()
	}
	return ctx, func() {
		cancel()
		m.publicSearchMu.Lock()
		if m.publicSearchGen == gen {
			m.publicSearchCancel = nil
		}
		m.publicSearchMu.Unlock()
	}
}

func (m *Manager) searchPublic(ctx context.Context, rpc publicSearchRPC, query string, current func() bool) (PublicSearch, error) {
	name := searchName(query)
	if name == "" {
		return PublicSearch{Query: query, Results: []PublicPeer{}}, nil
	}
	inChats := m.chatListIndex()
	// Results starts as an empty list rather than nil, so a search that matched
	// nothing serialises as [] and the page can tell "nothing matched" from a
	// malformed answer. Hidden is counted either way.
	out := PublicSearch{Query: query, Results: []PublicPeer{}}
	if usernameLike(name) {
		// An exact username is worth one lookup even when the name search also
		// runs: it is the only way to tell "that username is this channel" from
		// "a channel with a similar name exists".
		resolved, err := rpc.ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: name})
		switch {
		case err != nil && !tgerr.Is(err, "USERNAME_NOT_OCCUPIED", "USERNAME_INVALID"):
			// An @name that could not be looked up is a different answer from a
			// directory search that did not run, so it keeps its own identity
			// out of here rather than being folded into the search's failure.
			return PublicSearch{}, &UsernameLookupError{err}
		case err == nil:
			if peer, ok := publicPeerFromResolved(resolved, inChats); ok {
				out.Exact = &peer
			}
		}
		if err := ctx.Err(); err != nil {
			return PublicSearch{}, err
		}
		if current != nil && !current() {
			return PublicSearch{}, errStaleLinkRead
		}
	}
	// No filters. `broadcasts` and `bots` narrow the answer to channels and to
	// bots; leaving them unset asks the directory for everything, which is what a
	// person typing a name expects. Setting both was the reason a person's name or
	// a group's name could never match while the same word found them in Telegram
	// and in other clients: the request had already excluded them.
	found, err := rpc.ContactsSearch(ctx, &tg.ContactsSearchRequest{
		Q: name, Limit: publicSearchLimit,
	})
	if err != nil {
		return PublicSearch{}, err
	}
	// The directory call is the slow one. By the time it answers, the session
	// this search belongs to may have been retired - signed out, reconnected,
	// or the caller gone - and rows from a retired session must not reach the
	// page as if they were current.
	if err := ctx.Err(); err != nil {
		return PublicSearch{}, err
	}
	if current != nil && !current() {
		return PublicSearch{}, errStaleLinkRead
	}
	if found == nil {
		return out, nil
	}
	seen := map[string]bool{}
	if out.Exact != nil {
		seen[peerIdentity(out.Exact.Kind, out.Exact.ID)] = true
	}
	add := func(peer PublicPeer) {
		key := peerIdentity(peer.Kind, peer.ID)
		if peer.ID == 0 || seen[key] {
			return
		}
		if peer.Username == "" && !peer.InChats {
			// Nothing in this row could be opened from here: the page would draw
			// a row that does nothing. Counted, so the group can say so.
			out.Hidden++
			return
		}
		seen[key] = true
		out.Results = append(out.Results, peer)
	}
	for _, raw := range found.Chats {
		if peer, ok := publicPeerFromChat(raw, inChats); ok {
			add(peer)
		}
	}
	for _, raw := range found.Users {
		if peer, ok := publicPeerFromUser(raw, inChats); ok {
			add(peer)
		}
	}
	// What matters is how many the directory sent, not how many survived: a
	// full page means there are more behind it, whatever we could draw.
	out.Truncated = len(found.Chats)+len(found.Users) >= publicSearchLimit
	return out, nil
}

// searchName reduces what was typed to what Telegram matches on: a username, a
// t.me link, or plain text.
func searchName(query string) string {
	name := strings.TrimSpace(query)
	name = strings.TrimPrefix(name, "@")
	for _, prefix := range []string{"https://t.me/", "http://t.me/", "t.me/", "telegram.me/"} {
		name = strings.TrimPrefix(name, prefix)
	}
	name = strings.TrimPrefix(name, "@")
	name = strings.TrimPrefix(name, "s/")
	if at := strings.IndexAny(name, "/?#"); at >= 0 {
		name = name[:at]
	}
	return strings.TrimSpace(name)
}

// chatListIndex reads the cached dialog list once, so membership costs no
// request and a search writes nothing.
func (m *Manager) chatListIndex() func(string) bool {
	keys := map[string]bool{}
	if m.st != nil {
		if dialogs, err := m.st.Dialogs(); err == nil {
			for _, d := range dialogs {
				keys[d.PeerKey] = true
			}
		}
	}
	return func(key string) bool { return key != "" && keys[key] }
}

func peerIdentity(kind string, id int64) string {
	return kind + ":" + strconv.FormatInt(id, 10)
}

// usernameLike reports whether a query could be a Telegram username: 4 to 32
// characters of letters, digits and underscores, starting with a letter. A query
// with a space is a name, and asking Telegram to resolve it as a username would
// spend a request to be told it is not one.
func usernameLike(q string) bool {
	if len(q) < 4 || len(q) > 32 {
		return false
	}
	for i, r := range q {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
		case r == '_' || (i > 0 && r >= '0' && r <= '9'):
		default:
			return false
		}
	}
	return true
}

func publicPeerFromChat(raw tg.ChatClass, inChats func(string) bool) (PublicPeer, bool) {
	switch chat := raw.(type) {
	case *tg.Channel:
		// A channel carries Min and Left but no Deactivated flag; a basic group
		// carries Deactivated but no Min. Each case checks what its own type
		// has, which is what the compiler caught on the first build of this.
		if chat == nil || chat.Min || chat.ID == 0 {
			return PublicPeer{}, false
		}
		peer := peerFromChannel(chat)
		kind := "channel"
		if chat.Megagroup {
			kind = "group"
		}
		return PublicPeer{
			Kind:        kind,
			ID:          chat.ID,
			Title:       chat.Title,
			Username:    chat.Username,
			Members:     chat.ParticipantsCount,
			Verified:    chat.Verified,
			InChats:     inChats(peer.Key),
			Joinable:    chat.Left && !chat.Creator,
			JoinRequest: chat.JoinRequest,
			Scam:        chat.Scam,
			Fake:        chat.Fake,
			Restricted:  chat.Restricted,
		}, true
	case *tg.Chat:
		if chat == nil || chat.ID == 0 || chat.Deactivated {
			return PublicPeer{}, false
		}
		peer := peerFromChat(chat)
		return PublicPeer{
			Kind:    "group",
			ID:      chat.ID,
			Title:   chat.Title,
			Members: chat.ParticipantsCount,
			InChats: inChats(peer.Key),
		}, true
	}
	return PublicPeer{}, false
}

func publicPeerFromUser(raw tg.UserClass, inChats func(string) bool) (PublicPeer, bool) {
	user, ok := raw.(*tg.User)
	if !ok || user == nil || user.Min || user.ID == 0 || user.Deleted || user.Self {
		return PublicPeer{}, false
	}
	peer, ok := peerFromUser(user)
	if !ok {
		return PublicPeer{}, false
	}
	return PublicPeer{
		Kind:     "user",
		ID:       user.ID,
		Title:    peer.Title,
		Username: user.Username,
		Verified: user.Verified,
		Bot:      user.Bot,
		InChats:  inChats(peer.Key),
		// A person carries the same marks as a channel, and a fake "support"
		// account is the commonest impersonation in a directory: without these
		// it draws as a plain row beside the real one.
		Scam:       user.Scam,
		Fake:       user.Fake,
		Restricted: user.Restricted,
	}, true
}

// publicPeerFromResolved turns an exact username lookup into one row. It reads
// only what the lookup returned, so it is what the username means now.
func publicPeerFromResolved(resolved *tg.ContactsResolvedPeer, inChats func(string) bool) (PublicPeer, bool) {
	if resolved == nil {
		return PublicPeer{}, false
	}
	switch peer := resolved.Peer.(type) {
	case *tg.PeerChannel:
		if peer == nil || peer.ChannelID <= 0 {
			return PublicPeer{}, false
		}
		for _, raw := range resolved.Chats {
			if channel, ok := raw.(*tg.Channel); ok && channel != nil && channel.ID == peer.ChannelID {
				return publicPeerFromChat(channel, inChats)
			}
		}
	case *tg.PeerUser:
		if peer == nil || peer.UserID <= 0 {
			return PublicPeer{}, false
		}
		for _, raw := range resolved.Users {
			if user, ok := raw.(*tg.User); ok && user != nil && user.ID == peer.UserID {
				return publicPeerFromUser(user, inChats)
			}
		}
	}
	return PublicPeer{}, false
}
