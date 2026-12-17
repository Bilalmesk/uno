package tg

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"uno/internal/store"
)

// Link kinds the interface can act on.
const (
	LinkTelegram = "telegram"
	LinkExternal = "external"
)

// Link is what a link turned out to be. Only one of the payload fields is set
// for a given kind, and What says, in words, what an unrecognised link is.
type Link struct {
	Kind       string // LinkTelegram, LinkExternal, LinkUnsupported
	Username   string
	Invite     string
	Chatlist   string  // t.me/addlist/<slug>
	StickerSet string  // t.me/addstickers/<name>, t.me/addemoji/<name>
	Post       int     // exact message in the resolved peer
	ChannelID  int64   // private channel or supergroup from this account
	Start      *string // explicit bot start parameter; nil when absent
	What       string  // for an unsupported link: what it is, in a sentence
}

// LinkUnsupported marks a Telegram link whose type this build does not act on.
// It exists so such a link can say what it is instead of being handed to
// resolveUsername and coming back as USERNAME_INVALID.
const LinkUnsupported = "unsupported"

// ParseLinkEx classifies Telegram destinations without performing an action.
// Unsupported deep links must not silently open a different conversation.
func ParseLinkEx(raw string) Link {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return Link{Kind: LinkExternal}
	}
	q, err := url.ParseQuery(u.RawQuery)
	if strings.EqualFold(u.Scheme, "tg") {
		if err != nil || u.User != nil {
			return unsupportedLink("That Telegram link is not valid.")
		}
		var action string
		switch {
		case u.Host != "" && strings.Trim(u.Path, "/") == "":
			action = u.Host
		case u.Host == "" && u.Opaque != "":
			action = u.Opaque
		}
		switch strings.ToLower(action) {
		case "resolve":
			if q.Has("phone") {
				return unsupportedLink("Uno does not open Telegram phone-number links yet.")
			}
			return publicLink(q.Get("domain"), q.Get("post"), q.Has("post"), q)
		case "privatepost":
			return privatePostLink(q.Get("channel"), q.Get("post"), q)
		case "joinchat":
			return inviteLink(q.Get("invite"))
		case "addlist":
			return namedAction(q.Get("slug"), "folder")
		case "addstickers", "addemoji":
			return namedAction(q.Get("set"), "sticker")
		default:
			return unsupportedLink("Uno does not handle this type of Telegram link yet.")
		}
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return Link{Kind: LinkExternal}
	}
	if u.User != nil || (u.Port() != "" && !((scheme == "http" && u.Port() == "80") || (scheme == "https" && u.Port() == "443"))) {
		return Link{Kind: LinkExternal}
	}
	host := strings.ToLower(u.Hostname())
	parts := splitLinkPath(u.Path)
	switch host {
	case "t.me", "www.t.me", "telegram.me", "www.telegram.me", "telegram.dog", "www.telegram.dog":
	default:
		user, ok := strings.CutSuffix(host, ".t.me")
		if !ok || len(user) < 2 || !validUsername.MatchString(user) || reservedTelegramPath[user] {
			return Link{Kind: LinkExternal}
		}
		parts = append([]string{user}, parts...)
	}
	if err != nil {
		return unsupportedLink("That Telegram link is not valid.")
	}
	if len(parts) == 0 {
		return unsupportedLink("That Telegram link has no destination.")
	}
	switch p := strings.ToLower(parts[0]); p {
	case "s":
		// t.me/s is the web preview for a public channel, not its username.
		if len(parts) > 1 {
			parts = parts[1:]
			break
		}
		return unsupportedLink("That Telegram channel preview has no destination.")
	case "c":
		if len(parts) == 3 {
			return privatePostLink(parts[1], parts[2], q)
		}
		return unsupportedLink("Uno does not open this type of private Telegram link.")
	case "joinchat":
		if len(parts) == 2 {
			return inviteLink(parts[1])
		}
		return unsupportedLink("That Telegram invite link has no invite code.")
	case "addlist", "addstickers", "addemoji":
		if len(parts) != 2 {
			return unsupportedLink("That Telegram link has no destination.")
		}
		if p == "addlist" {
			return namedAction(parts[1], "folder")
		}
		return namedAction(parts[1], "sticker")
	}
	if strings.HasPrefix(parts[0], "+") {
		if len(parts) != 1 || digitsOnly.MatchString(strings.TrimPrefix(parts[0], "+")) {
			return unsupportedLink("Uno does not open Telegram phone-number links yet.")
		}
		return inviteLink(strings.TrimPrefix(parts[0], "+"))
	}
	if reservedTelegramPath[strings.ToLower(parts[0])] {
		return unsupportedLink("Uno does not handle this type of Telegram link yet.")
	}
	if len(parts) == 1 {
		return publicLink(parts[0], "", false, q)
	}
	if len(parts) == 2 {
		return publicLink(parts[0], parts[1], true, q)
	}
	return unsupportedLink("Uno does not open this type of Telegram message link yet.")
}

var validUsername = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)
var linkToken = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
var digitsOnly = regexp.MustCompile(`^[0-9]+$`)

var reservedTelegramPath = map[string]bool{
	"a": true, "addemoji": true, "addlist": true, "addstickers": true,
	"addstyle": true, "addtheme": true, "auction": true, "auth": true,
	"boost": true, "c": true, "call": true, "confirmphone": true, "contact": true,
	"giftcode": true, "invoice": true, "joinchat": true, "k": true, "login": true,
	"m": true, "nft": true, "proxy": true, "s": true, "setlanguage": true,
	"share": true, "socks": true, "web": true, "www": true, "z": true,
}

func splitLinkPath(path string) []string {
	trimmed := strings.Trim(path, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func unsupportedLink(what string) Link { return Link{Kind: LinkUnsupported, What: what} }

func publicLink(user, post string, hasPost bool, q url.Values) Link {
	user = strings.TrimPrefix(user, "@")
	if !validUsername.MatchString(user) {
		return unsupportedLink("That Telegram link has no valid username.")
	}
	if hasSpecialPurpose(q) {
		return unsupportedLink("Uno does not handle the extra action in this Telegram link yet.")
	}
	link := Link{Kind: LinkTelegram, Username: user}
	if hasPost {
		id, ok := validPostID(post)
		if !ok || q.Has("start") {
			return unsupportedLink("That Telegram message link has no valid post number.")
		}
		link.Post = id
	}
	if q.Has("start") {
		start := q.Get("start")
		if len(q["start"]) != 1 || len(start) > 64 || (start != "" && !linkToken.MatchString(start)) {
			return unsupportedLink("That Telegram bot link contains an invalid Start parameter.")
		}
		link.Start = &start
	}
	return link
}

func privatePostLink(channel, post string, q url.Values) Link {
	id, ok := validPostID(post)
	channelID, err := strconv.ParseInt(channel, 10, 64)
	if err != nil || channelID <= 0 || !digitsOnly.MatchString(channel) || !ok || hasSpecialPurpose(q) || q.Has("start") {
		return unsupportedLink("Uno does not open this type of private Telegram link.")
	}
	return Link{Kind: LinkTelegram, ChannelID: channelID, Post: id}
}

func hasSpecialPurpose(q url.Values) bool {
	for _, key := range []string{"admin", "appname", "attach", "choose", "comment", "direct", "game", "option", "profile", "startapp", "startattach", "startchannel", "startgroup", "t", "task", "text", "thread"} {
		if q.Has(key) {
			return true
		}
	}
	return false
}

func validPostID(raw string) (int, bool) {
	id, err := strconv.ParseInt(raw, 10, 32)
	return int(id), err == nil && id > 0 && digitsOnly.MatchString(raw)
}

func inviteLink(invite string) Link {
	if !linkToken.MatchString(invite) {
		return unsupportedLink("That Telegram invite link has no valid invite code.")
	}
	return Link{Kind: LinkTelegram, Invite: invite}
}

func namedAction(value, kind string) Link {
	if !linkToken.MatchString(value) {
		return unsupportedLink("That Telegram link has no valid destination.")
	}
	if kind == "folder" {
		return Link{Kind: LinkTelegram, Chatlist: value}
	}
	return Link{Kind: LinkTelegram, StickerSet: value}
}

// ParseLink classifies a link. Telegram links carry a username or an invite
// hash; everything else is somebody else's website.
func ParseLink(raw string) (kind, username, invite string) {
	link := ParseLinkEx(raw)
	if link.Kind == LinkUnsupported {
		// Still a Telegram link as far as routing goes; OpenLink is what says
		// what it is in words.
		return LinkTelegram, "", ""
	}
	return link.Kind, link.Username, link.Invite
}

// OpenLink resolves ordinary Telegram destinations. Chat invites are routed
// through ResolveChatInvite so joining always requires an exact preview.
func (m *Manager) OpenLink(ctx context.Context, link Link) (string, int, bool, error) {
	if link.Kind == LinkExternal {
		return "", 0, false, nil
	}
	if link.Kind == LinkUnsupported {
		return "", 0, false, errors.New(link.What)
	}
	if link.ChannelID != 0 {
		key := fmt.Sprintf("channel:%d", link.ChannelID)
		peer, err := m.st.GetPeer(key)
		if err != nil || peer.Kind != store.KindChannel || peer.AccessHash == 0 {
			return "", 0, false, errors.New("That private chat is not available in this account.")
		}
		return key, link.Post, false, nil
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return "", 0, false, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	if link.Chatlist != "" {
		// A folder link is added from its own dialog, where the chats to join
		// are chosen. Nothing on this path may join: JoinFolderLink is the only
		// function that can, and it is not reachable from here.
		return "", 0, false, errors.New("that folder link has to be added from its dialog")
	}
	if link.StickerSet != "" {
		return "", 0, false, m.installStickerSet(ctx, link.StickerSet)
	}
	if link.Username != "" {
		return m.openUsernameLink(ctx, client.API(), link, current)
	}
	return "", 0, false, errors.New("that link does not point at a chat")
}

var errStaleLinkRead = errors.New("This Telegram view is no longer active.")

func (m *Manager) linkReadSession(ctx context.Context) (*telegram.Client, func() bool) {
	m.mu.Lock()
	client, self := m.client, m.self
	m.mu.Unlock()
	return client, func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && client != nil && self != nil && m.client == client &&
			m.self == self && m.state == StateReady
	}
}

// Resolve and cache only the actual destination. The selected history route
// owns the one live read; in particular an exact post never prefetches latest.
func (m *Manager) openUsernameLink(ctx context.Context, rpc usernameLinkRPC, link Link, current func() bool) (string, int, bool, error) {
	if !current() {
		return "", 0, false, errStaleLinkRead
	}
	resolved, err := rpc.ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: link.Username})
	if !current() {
		return "", 0, false, errStaleLinkRead
	}
	if err != nil {
		return "", 0, false, humanError(err)
	}
	if resolved != nil {
		switch p := resolved.Peer.(type) {
		case *tg.PeerUser:
			// An exact channel-post link can't fall through to a user chat.
			if p != nil && p.UserID > 0 && link.Post == 0 {
				for _, u := range resolved.Users {
					user, ok := u.(*tg.User)
					if !ok || user == nil || user.ID != p.UserID || user.Min || user.Deleted {
						continue
					}
					// A zero hash is useful only for the verified current
					// account, which History can address as InputPeerSelf.
					if user.AccessHash == 0 {
						m.mu.Lock()
						self := m.self != nil && m.self.ID == user.ID
						m.mu.Unlock()
						if !self {
							break
						}
					}
					if err := m.cacheUserEntity(user); err != nil {
						break
					}
					return fmt.Sprintf("user:%d", user.ID), link.Post, false, nil
				}
			}
		case *tg.PeerChannel:
			if channel, ok := resolvedPeerChannel(resolved); ok {
				peer := peerFromChannel(channel)
				if err := m.st.UpsertPeer(peer); err != nil {
					break
				}
				// Neither the presence nor absence of a cached dialog changes
				// Telegram's membership signal for this resolved channel.
				canJoin := canJoinChannel(!channel.Left, nil, peer.Key)
				if !canJoin {
					// This read says the account is in the channel, so a request
					// that was only waiting has been answered: drop the
					// reservation instead of leaving the composer locked for the
					// rest of the run.
					m.settleChannelJoinPending(peer.Key)
				}
				if !current() {
					return "", 0, false, errStaleLinkRead
				}
				return peer.Key, link.Post, canJoin, nil
			}
		case *tg.PeerChat:
			if p != nil && p.ChatID > 0 && link.Post == 0 {
				for _, raw := range resolved.Chats {
					chat, ok := raw.(*tg.Chat)
					if !ok || chat == nil || chat.ID != p.ChatID || chat.Left || chat.Deactivated {
						continue
					}
					peer := peerFromChat(chat)
					if err := m.st.UpsertPeer(peer); err == nil {
						return peer.Key, link.Post, false, nil
					}
					break
				}
			}
		}
	}
	return "", 0, false, errChannelInvalid
}

// canJoinChannel decides whether a public channel preview offers Join. Left is
// the only membership signal a read can see, and it is set for a stranger as
// well as for someone who left, so the bar shows whenever the server does not
// say the account is in; a member who sees it pays one click that comes back
// already a participant and hides the bar again.
//
// The account's own chat list is deliberately not consulted. A dialog row can be
// missing for a real member, never synced or joined on another device, and
// reading that absence as "not a member" hides the only way in, while a row that
// outlives a departure hides it from someone who needs it. The dialogs argument
// stays in the signature so that a decision to consult the list again has to
// change this function and answer to the tests below it.
func canJoinChannel(serverJoined bool, _ []store.Dialog, _ string) bool {
	return !serverJoined
}

// installStickerSet follows a t.me/addstickers or t.me/addemoji link.
func (m *Manager) installStickerSet(ctx context.Context, name string) error {
	set := &tg.InputStickerSetShortName{ShortName: name}
	if _, err := m.client.API().MessagesGetStickerSet(ctx, &tg.MessagesGetStickerSetRequest{Stickerset: set}); err != nil {
		return humanError(err)
	}
	if _, err := m.client.API().MessagesInstallStickerSet(ctx, &tg.MessagesInstallStickerSetRequest{
		Stickerset: set,
		Archived:   false,
	}); err != nil {
		return humanError(err)
	}
	m.hub.Publish(Event{Type: "notice", Data: map[string]string{"text": "Added " + name}})
	return nil
}
