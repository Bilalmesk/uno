package tg

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"strconv"
	"strings"

	"github.com/gotd/td/tg"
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
	Chatlist   string // t.me/addlist/<slug>
	StickerSet string // t.me/addstickers/<name>, t.me/addemoji/<name>
	Post       int    // t.me/<channel>/<id>
	What       string // for an unsupported link: what it is, in a sentence
}

// LinkUnsupported marks a Telegram link whose type this build does not act on.
// It exists so such a link can say what it is instead of being handed to
// resolveUsername and coming back as USERNAME_INVALID.
const LinkUnsupported = "unsupported"

// ParseLinkEx classifies a link in full: a chat, an invite, a folder invite, a
// sticker set, a message inside a channel, or somebody else's website.
func ParseLinkEx(raw string) Link {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return Link{Kind: LinkExternal}
	}
	if strings.EqualFold(u.Scheme, "tg") {
		q := u.Query()
		switch strings.ToLower(u.Host) {
		case "resolve":
			return Link{Kind: LinkTelegram, Username: strings.TrimPrefix(q.Get("domain"), "@")}
		case "joinchat":
			if q.Get("invite") == "" {
				return Link{Kind: LinkUnsupported, What: "that is an invite link with no invite in it"}
			}
			return Link{Kind: LinkTelegram, Invite: q.Get("invite")}
		}
		// tg:// with nothing after it is still a Telegram link, just not one
		// that points anywhere.
		return Link{Kind: LinkUnsupported, What: "that is a Telegram link this build does not handle yet"}
	}
	if u.Host == "" {
		return Link{Kind: LinkExternal}
	}
	// The host is not enough: ftp://t.me/x and javascript://t.me/x have the
	// same host and are not Telegram links. Only these schemes are ours.
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	default:
		return Link{Kind: LinkExternal}
	}
	host := strings.ToLower(strings.TrimPrefix(u.Host, "www."))
	switch host {
	case "t.me", "telegram.me", "telegram.dog":
	default:
		return Link{Kind: LinkExternal}
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		return Link{Kind: LinkUnsupported, What: "that is a Telegram link with nothing in it"}
	}
	switch {
	case parts[0] == "addlist" && len(parts) > 1:
		return Link{Kind: LinkTelegram, Chatlist: parts[1]}
	case parts[0] == "addstickers" && len(parts) > 1:
		return Link{Kind: LinkTelegram, StickerSet: parts[1]}
	case parts[0] == "addemoji" && len(parts) > 1:
		return Link{Kind: LinkTelegram, StickerSet: parts[1]}
	case parts[0] == "addtheme":
		return Link{Kind: LinkUnsupported, What: "that is a theme link, and Uno does not install themes yet"}
	case parts[0] == "s" && len(parts) > 1:
		return Link{Kind: LinkTelegram, Username: parts[1]}
	case parts[0] == "joinchat" && len(parts) > 1:
		return Link{Kind: LinkTelegram, Invite: parts[1]}
	case parts[0] == "joinchat":
		// /joinchat with nothing after it is not a username called joinchat.
		return Link{Kind: LinkUnsupported, What: "that is an invite link with no invite in it"}
	case strings.HasPrefix(parts[0], "+"):
		return Link{Kind: LinkTelegram, Invite: strings.TrimPrefix(parts[0], "+")}
	case parts[0] == "c" && len(parts) > 2:
		return Link{Kind: LinkUnsupported, What: "that is a private message link, which needs the chat to be open already"}
	case len(parts) > 1:
		post := 0
		if n, cerr := strconv.Atoi(parts[1]); cerr == nil {
			post = n
		}
		return Link{Kind: LinkTelegram, Username: strings.TrimPrefix(parts[0], "@"), Post: post}
	}
	return Link{Kind: LinkTelegram, Username: strings.TrimPrefix(parts[0], "@")}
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
func (m *Manager) OpenLink(ctx context.Context, raw string) (string, int, error) {
	link := ParseLinkEx(raw)
	if link.Kind == LinkExternal {
		return "", 0, nil
	}
	if link.Kind == LinkUnsupported {
		return "", 0, errors.New(link.What)
	}
	if link.Chatlist != "" {
		return "", 0, m.joinChatlist(ctx, link.Chatlist)
	}
	if link.StickerSet != "" {
		return "", 0, m.installStickerSet(ctx, link.StickerSet)
	}
	username, invite := link.Username, link.Invite
	if username != "" {
		res, err := m.client.API().ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: username})
		if err != nil {
			return "", 0, humanError(err)
		}
		if res == nil || res.Peer == nil {
			return "", 0, fmt.Errorf("Telegram does not know a chat called %s", username)
		}
		m.absorbEntities(res.Users, res.Chats)
		if key, ok := PeerKey(res.Peer); ok {
			m.hub.Publish(Event{Type: "dialogs", Data: nil})
			return key, link.Post, nil
		}
		return "", 0, errors.New("that link points at something Uno cannot open")
	}
	if invite != "" {
		checked, err := m.client.API().MessagesCheckChatInvite(ctx, invite)
		if err != nil {
			return "", 0, humanError(err)
		}
		switch v := checked.(type) {
		case *tg.ChatInviteAlready:
			if key, ok := PeerKey(peerOfChat(v.Chat)); ok {
				m.hub.Publish(Event{Type: "dialogs", Data: nil})
				return key, 0, nil
			}
		case *tg.ChatInvite:
			if _, err := m.client.API().MessagesImportChatInvite(ctx, invite); err != nil {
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
// then join it with the chats the link suggests. Folder membership is the
// server's, so the list is refreshed from Telegram afterwards rather than
// guessed at.
func (m *Manager) joinChatlist(ctx context.Context, slug string) error {
	inv, err := m.client.API().ChatlistsCheckChatlistInvite(ctx, slug)
	if err != nil {
		return humanError(err)
	}
	switch v := inv.(type) {
	case *tg.ChatlistsChatlistInviteAlready:
		if err := m.SyncDialogs(ctx); err != nil {
			log.Printf("uno: folder link already joined, list refresh failed: %v", err)
		}
		m.hub.Publish(Event{Type: "dialogs", Data: nil})
		return nil
	case *tg.ChatlistsChatlistInvite:
		peers := make([]tg.InputPeerClass, 0, len(v.Peers))
		for _, p := range v.Peers {
			key, ok := PeerKey(p)
			if !ok {
				continue
			}
			ip, ierr := m.inputPeer(key)
			if ierr != nil {
				log.Printf("uno: folder link skipped a chat: %v", ierr)
				continue
			}
			peers = append(peers, ip)
		}
		if _, err := m.client.API().ChatlistsJoinChatlistInvite(ctx, &tg.ChatlistsJoinChatlistInviteRequest{
			Slug:  slug,
			Peers: peers,
		}); err != nil {
			return humanError(err)
		}
		if err := m.SyncDialogs(ctx); err != nil {
			log.Printf("uno: joined a folder but could not refresh the list: %v", err)
		}
		m.hub.Publish(Event{Type: "dialogs", Data: nil})
		return nil
	}
	return errors.New("that folder link could not be read")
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
