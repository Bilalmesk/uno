package tg

import (
	"context"
	"errors"
	"fmt"
	"log"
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

// FolderLinkPeer is one chat a shared folder link offers. Already marks a chat
// the account has joined before, so the interface can show it without letting
// a second join change anything.
type FolderLinkPeer struct {
	Key     string `json:"key"`
	Title   string `json:"title"`
	Kind    string `json:"kind,omitempty"`
	Group   bool   `json:"group,omitempty"`
	Already bool   `json:"already,omitempty"`
}

// FolderLinkPreview is what a t.me/addlist link holds before anything is
// joined. Nothing here changes the account.
type FolderLinkPreview struct {
	Title    string           `json:"title"`
	Emoticon string           `json:"emoticon,omitempty"`
	Already  bool             `json:"already"`
	FilterID int              `json:"filter_id,omitempty"`
	Peers    []FolderLinkPeer `json:"peers"`
}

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

func peerOfChat(c tg.ChatClass) tg.PeerClass {
	switch v := c.(type) {
	case *tg.Chat:
		return &tg.PeerChat{ChatID: v.ID}
	case *tg.Channel:
		return &tg.PeerChannel{ChannelID: v.ID}
	}
	return nil
}

// OpenLink resolves a Telegram link to a peer key, joining the chat when the
// link is an invite.
func (m *Manager) OpenLink(ctx context.Context, link Link) (string, int, error) {
	if link.Kind == LinkExternal {
		return "", 0, nil
	}
	if link.Kind == LinkUnsupported {
		return "", 0, errors.New(link.What)
	}
	if link.ChannelID != 0 {
		key := fmt.Sprintf("channel:%d", link.ChannelID)
		peer, err := m.st.GetPeer(key)
		if err != nil || peer.Kind != store.KindChannel || peer.AccessHash == 0 {
			return "", 0, errors.New("That private chat is not available in this account.")
		}
		return key, link.Post, nil
	}
	m.mu.Lock()
	client := m.client
	m.mu.Unlock()
	if client == nil {
		return "", 0, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	if link.Chatlist != "" {
		return "", 0, m.joinChatlist(ctx, link.Chatlist)
	}
	if link.StickerSet != "" {
		return "", 0, m.installStickerSet(ctx, link.StickerSet)
	}
	username, invite := link.Username, link.Invite
	if username != "" {
		res, err := client.API().ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: username})
		if err != nil {
			return "", 0, humanError(err)
		}
		if res == nil || res.Peer == nil {
			return "", 0, fmt.Errorf("Telegram does not know a chat called %s", username)
		}
		m.absorbEntities(res.Users, res.Chats)
		if key, ok := PeerKey(res.Peer); ok {
			return key, link.Post, nil
		}
		return "", 0, errors.New("that link points at something Uno cannot open")
	}
	if invite != "" {
		checked, err := client.API().MessagesCheckChatInvite(ctx, invite)
		if err != nil {
			return "", 0, humanError(err)
		}
		switch v := checked.(type) {
		case *tg.ChatInviteAlready:
			m.absorbEntities(nil, []tg.ChatClass{v.Chat})
			if key, ok := PeerKey(peerOfChat(v.Chat)); ok {
				m.hub.Publish(Event{Type: "dialogs", Data: nil})
				return key, 0, nil
			}
		case *tg.ChatInvite:
			if _, err := client.API().MessagesImportChatInvite(ctx, invite); err != nil {
				return "", 0, humanError(err)
			}
			if err := m.SyncDialogs(ctx); err != nil {
				log.Printf("uno: joined an invite but could not refresh the list: %v", err)
			}
			m.hub.Publish(Event{Type: "dialogs", Data: nil})
			return "", 0, nil
		}
		return "", 0, errors.New("that invite could not be opened")
	}
	return "", 0, errors.New("that link does not point at a chat")
}

// joinChatlist follows a t.me/addlist link: ask Telegram what the folder holds,
// then join it with every chat the link suggests. Folder membership is the
// server's, so the list is refreshed from Telegram afterwards rather than
// guessed at.
func (m *Manager) joinChatlist(ctx context.Context, slug string) error {
	_, err := m.JoinFolderLink(ctx, slug, nil)
	return err
}

// folderLinkClient returns the connected client, or the sentence the interface
// should show while the account is not ready.
func (m *Manager) folderLinkClient() (client *telegram.Client, err error) {
	m.mu.Lock()
	client = m.client
	m.mu.Unlock()
	if client == nil {
		return nil, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	return client, nil
}

// folderLinkPeers pairs the invite's peer list with the names Telegram sent
// alongside it. The invite's order is kept so the dialog does not reshuffle
// between a preview and a retry, and an unnamed peer still gets a stable row
// rather than disappearing.
func folderLinkPeers(peers []tg.PeerClass, chats []tg.ChatClass, users []tg.UserClass, already bool) []FolderLinkPeer {
	info := make(map[string]store.Peer, len(chats)+len(users))
	for _, c := range chats {
		switch v := c.(type) {
		case *tg.Channel:
			p := peerFromChannel(v)
			info[p.Key] = p
		case *tg.ChannelForbidden:
			p := peerFromForbidden(v)
			info[p.Key] = p
		case *tg.Chat:
			p := peerFromChat(v)
			info[p.Key] = p
		}
	}
	for _, u := range users {
		v, ok := u.(*tg.User)
		if !ok || v == nil {
			continue
		}
		if p, ok := peerFromUser(v); ok {
			info[p.Key] = p
		}
	}
	out := make([]FolderLinkPeer, 0, len(peers))
	for _, peer := range peers {
		key, ok := PeerKey(peer)
		if !ok {
			continue
		}
		p := info[key]
		title := p.Title
		if title == "" {
			title = key
		}
		out = append(out, FolderLinkPeer{Key: key, Title: title, Kind: p.Kind, Group: p.Group, Already: already})
	}
	return out
}

// PreviewFolderLink reads a shared folder without joining anything. It also
// says which chats the account already has, so a second visit to the same link
// can offer the chats that were added since instead of pretending the folder
// is new.
func (m *Manager) PreviewFolderLink(ctx context.Context, slug string) (FolderLinkPreview, error) {
	client, err := m.folderLinkClient()
	if err != nil {
		return FolderLinkPreview{}, err
	}
	inv, err := client.API().ChatlistsCheckChatlistInvite(ctx, slug)
	if err != nil {
		return FolderLinkPreview{}, humanError(err)
	}
	switch v := inv.(type) {
	case *tg.ChatlistsChatlistInvite:
		m.absorbEntities(v.Users, v.Chats)
		return FolderLinkPreview{
			Title:    v.Title.Text,
			Emoticon: v.Emoticon,
			Peers:    folderLinkPeers(v.Peers, v.Chats, v.Users, false),
		}, nil
	case *tg.ChatlistsChatlistInviteAlready:
		m.absorbEntities(v.Users, v.Chats)
		preview := FolderLinkPreview{Already: true, FilterID: v.FilterID}
		if m.st != nil {
			if folders, ferr := m.st.ChatFolders(); ferr == nil {
				for _, f := range folders.Filters {
					if f.ID == v.FilterID {
						preview.Title, preview.Emoticon = f.Title, f.Emoticon
						break
					}
				}
			}
		}
		preview.Peers = append(
			folderLinkPeers(v.MissingPeers, v.Chats, v.Users, false),
			folderLinkPeers(v.AlreadyPeers, v.Chats, v.Users, true)...,
		)
		return preview, nil
	}
	return FolderLinkPreview{}, errors.New("that folder link could not be read")
}

// JoinFolderLink joins the chats selected from a shared folder link. A nil
// selection means every chat the link offers (the old one-click behaviour);
// an empty, explicit selection is a mistake the caller has to correct. The
// invite is checked again here so a crafted request cannot add peers the link
// never named.
func (m *Manager) JoinFolderLink(ctx context.Context, slug string, selected []string) (int, error) {
	client, err := m.folderLinkClient()
	if err != nil {
		return 0, err
	}
	inv, err := client.API().ChatlistsCheckChatlistInvite(ctx, slug)
	if err != nil {
		return 0, humanError(err)
	}
	var wanted []tg.PeerClass
	already := false
	switch v := inv.(type) {
	case *tg.ChatlistsChatlistInvite:
		wanted = v.Peers
		m.absorbEntities(v.Users, v.Chats)
	case *tg.ChatlistsChatlistInviteAlready:
		already = true
		wanted = v.MissingPeers
		m.absorbEntities(v.Users, v.Chats)
	default:
		return 0, errors.New("that folder link could not be read")
	}
	all := selected == nil
	if !all && len(selected) == 0 {
		return 0, errors.New("Choose at least one chat to join.")
	}
	chosen := make(map[string]bool, len(selected))
	for _, key := range selected {
		chosen[key] = true
	}
	peers := make([]tg.InputPeerClass, 0, len(wanted))
	seen := make(map[string]bool, len(wanted))
	for _, p := range wanted {
		key, ok := PeerKey(p)
		if !ok || seen[key] || (!all && !chosen[key]) {
			continue
		}
		ip, ierr := m.inputPeer(key)
		if ierr != nil {
			log.Printf("uno: folder link skipped %s: %v", key, ierr)
			continue
		}
		peers = append(peers, ip)
		seen[key] = true
	}
	if len(peers) == 0 {
		if already {
			// The folder is already here and no chat was left to add.
			return 0, nil
		}
		return 0, errors.New("Choose at least one chat to join.")
	}
	if _, err := client.API().ChatlistsJoinChatlistInvite(ctx, &tg.ChatlistsJoinChatlistInviteRequest{
		Slug:  slug,
		Peers: peers,
	}); err != nil {
		return 0, humanError(err)
	}
	if err := m.SyncDialogs(ctx); err != nil {
		log.Printf("uno: joined a folder but could not refresh the list: %v", err)
	}
	m.requestFolderRefresh()
	m.hub.Publish(Event{Type: "dialogs", Data: nil})
	return len(peers), nil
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
