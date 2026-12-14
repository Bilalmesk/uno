package tg

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/gotd/td/tg"
)

// Link kinds the interface can act on.
const (
	LinkTelegram = "telegram"
	LinkExternal = "external"
)

// ParseLink classifies a link. Telegram links carry a username or an invite
// hash; everything else is somebody else's website.
func ParseLink(raw string) (kind, username, invite string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return LinkExternal, "", ""
	}
	if strings.HasPrefix(raw, "tg:") {
		u, err := url.Parse(raw)
		if err != nil {
			return LinkExternal, "", ""
		}
		q := u.Query()
		switch u.Host {
		case "resolve":
			return LinkTelegram, strings.TrimPrefix(q.Get("domain"), "@"), ""
		case "joinchat":
			return LinkTelegram, "", q.Get("invite")
		}
		return LinkTelegram, "", ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return LinkExternal, "", ""
	}
	host := strings.ToLower(strings.TrimPrefix(u.Host, "www."))
	switch host {
	case "t.me", "telegram.me", "telegram.dog":
	default:
		return LinkExternal, "", ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		return LinkTelegram, "", ""
	}
	if strings.HasPrefix(parts[0], "+") {
		return LinkTelegram, "", strings.TrimPrefix(parts[0], "+")
	}
	if parts[0] == "joinchat" && len(parts) > 1 {
		return LinkTelegram, "", parts[1]
	}
	return LinkTelegram, strings.TrimPrefix(parts[0], "@"), ""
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

func firstChatKey(u tg.UpdatesClass) (string, bool) {
	var chats []tg.ChatClass
	switch v := u.(type) {
	case *tg.Updates:
		chats = v.Chats
	case *tg.UpdatesCombined:
		chats = v.Chats
	}
	for _, c := range chats {
		if key, ok := PeerKey(peerOfChat(c)); ok {
			return key, true
		}
	}
	return "", false
}

// OpenLink resolves a Telegram link to a peer key, joining the chat when the
// link is an invite.
func (m *Manager) OpenLink(ctx context.Context, raw string) (string, error) {
	kind, username, invite := ParseLink(raw)
	if kind != LinkTelegram {
		return "", nil
	}
	if username != "" {
		res, err := m.client.API().ContactsResolveUsername(ctx, username)
		if err != nil {
			return "", humanError(err)
		}
		if res == nil || res.Peer == nil {
			return "", fmt.Errorf("Telegram does not know a chat called %s", username)
		}
		m.absorbEntities(res.Users, res.Chats)
		if key, ok := PeerKey(res.Peer); ok {
			m.hub.Publish(Event{Type: "dialogs", Data: nil})
			return key, nil
		}
		return "", errors.New("that link points at something Uno cannot open")
	}
	if invite != "" {
		checked, err := m.client.API().MessagesCheckChatInvite(ctx, invite)
		if err != nil {
			return "", humanError(err)
		}
		switch v := checked.(type) {
		case *tg.ChatInviteAlready:
			if key, ok := PeerKey(peerOfChat(v.Chat)); ok {
				m.hub.Publish(Event{Type: "dialogs", Data: nil})
				return key, nil
			}
		case *tg.ChatInvite:
			updates, err := m.client.API().MessagesImportChatInvite(ctx, invite)
			if err != nil {
				return "", humanError(err)
			}
			if key, ok := firstChatKey(updates); ok {
				m.hub.Publish(Event{Type: "dialogs", Data: nil})
				return key, nil
			}
		}
		return "", errors.New("that invite could not be opened")
	}
	return "", errors.New("that link does not point at a chat")
}
