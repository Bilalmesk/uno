package tg

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var ErrPeerProfileUnavailable = errors.New("Chat profile is unavailable.")

// PeerProfile is a display-only projection, never a raw Telegram envelope or
// store.Peer. Only a confirmed positive member-count hint is persisted.
type PeerProfile struct {
	GroupDefaults *GroupDefaults `json:"group_defaults,omitempty"`
	Peer          string         `json:"peer"`
	Kind          string         `json:"kind"`
	Name          string         `json:"name"`
	Username      string         `json:"username,omitempty"`
	About         string         `json:"about,omitempty"`
	Phone         string         `json:"phone,omitempty"`
	Contact       bool           `json:"contact,omitempty"`
	Mutual        bool           `json:"mutual,omitempty"`
	// Blocked is whether this account has blocked the user, as Telegram's own
	// UserFull reported it. Only live reads know it; a cached profile is false.
	Blocked     bool              `json:"blocked,omitempty"`
	Verified    bool              `json:"verified,omitempty"`
	Avatar      bool              `json:"avatar,omitempty"`
	MemberCount *int              `json:"member_count,omitempty"`
	OnlineCount *int              `json:"online_count,omitempty"`
	GroupCall   *ProfileGroupCall `json:"group_call,omitempty"`
	// PeerID is the peer's numeric Telegram id as a decimal string (64-bit ids
	// lose precision as JS numbers). Only the local "Show peer ID in profile"
	// setting displays it; the access hash is never part of the projection.
	PeerID string `json:"peer_id,omitempty"`
	Live   bool   `json:"live"`
}

type peerProfileRPC interface {
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
	MessagesGetFullChat(context.Context, int64) (*tg.MessagesChatFull, error)
	ChannelsGetFullChannel(context.Context, tg.InputChannelClass) (*tg.MessagesChatFull, error)
}

// ProfileGroupCall contains display facts only. Never project an input call,
// its access hash, stream DC, participants or transport parameters.
type ProfileGroupCall struct {
	Title        string `json:"title,omitempty"`
	Participants int    `json:"participants"`
	Scheduled    int    `json:"scheduled,omitempty"`
	Reminder     *bool  `json:"reminder,omitempty"`
	Revision     string `json:"revision,omitempty"`
	ref          *tg.InputGroupCall
}

type groupCallReader interface {
	PhoneGetGroupCall(context.Context, *tg.PhoneGetGroupCallRequest) (*tg.PhoneGroupCall, error)
}

// Reading a group profile must never join the call or set up ICE. Only ask
// for metadata, leaving time for the profile to succeed if this read stalls.
func profileGroupCall(ctx context.Context, api peerProfileRPC, info interface {
	GetCall() (tg.InputGroupCallClass, bool)
}) *ProfileGroupCall {
	raw, present := info.GetCall()
	ref, _ := raw.(*tg.InputGroupCall)
	reader, ok := api.(groupCallReader)
	if !ok || !present || ref == nil || ref.ID == 0 || ref.AccessHash == 0 || ctx.Err() != nil {
		return nil
	}
	const budget = 1500 * time.Millisecond
	if until, ok := ctx.Deadline(); ok && time.Until(until) < budget+250*time.Millisecond {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	result, err := reader.PhoneGetGroupCall(ctx, &tg.PhoneGetGroupCallRequest{Call: ref, Limit: 0})
	if err != nil || ctx.Err() != nil || result == nil {
		return nil
	}
	call, _ := result.Call.(*tg.GroupCall)
	if call == nil || call.ID != ref.ID || call.ParticipantsCount < 0 {
		return nil
	}
	title, _ := call.GetTitle()
	scheduled, _ := call.GetScheduleDate()
	if scheduled < 0 {
		return nil
	}
	out := &ProfileGroupCall{Title: profileText(title, 120, false), Participants: call.ParticipantsCount, Scheduled: scheduled}
	if int64(scheduled) > time.Now().Unix() && call.AccessHash == ref.AccessHash {
		// A comparison key only. Never accept a Telegram call reference from the UI.
		out.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%d/%d", ref.ID, scheduled))))
		subscribed := call.ScheduleStartSubscribed
		out.Reminder, out.ref = &subscribed, ref
	}
	return out
}

var (
	peerProfileUsername = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
	peerProfilePhone    = regexp.MustCompile(`^\+?[0-9]{5,15}$`)
)

func profileText(value string, max int, multiline bool) string {
	value = strings.Map(func(r rune) rune {
		switch {
		case multiline && r == '\n':
			return '\n'
		case unicode.IsControl(r) || (r >= '\u202a' && r <= '\u202e') || (r >= '\u2066' && r <= '\u2069'):
			return -1
		default:
			return r
		}
	}, value)
	runes := []rune(strings.TrimSpace(value))
	if len(runes) > max {
		runes = runes[:max]
	}
	return string(runes)
}

func profileUsername(name string) string {
	if !peerProfileUsername.MatchString(name) {
		return ""
	}
	return name
}

func cachedPeerProfile(peer store.Peer) PeerProfile {
	if peer.Deleted {
		return PeerProfile{Peer: peer.Key, Kind: "deleted"}
	}
	kind := peer.Kind
	switch {
	case peer.Self:
		kind = "self"
	case peer.Bot:
		kind = "bot"
	case peer.Kind == store.KindChat:
		kind = "group"
	case peer.Kind == store.KindChannel && peer.Group:
		kind = "supergroup"
	}
	name := profileText(peer.Title, 120, false)
	// The dialog cache uses this placeholder when Telegram did not give
	// a name. It is not a profile field and would expose the numeric ID.
	if peer.Kind == store.KindUser && name == fmt.Sprintf("User %d", peer.ID) {
		name = ""
	}
	return PeerProfile{
		Peer: peer.Key, Kind: kind, Name: name,
		Username: profileUsername(peer.Username), Verified: peer.Verified,
		Contact: kind == "user" && peer.Contact != nil && *peer.Contact, Avatar: peer.PhotoID != 0,
		PeerID: strconv.FormatInt(peer.ID, 10),
	}
}

func (m *Manager) ChatPeerProfile(ctx context.Context, key string) (PeerProfile, error) {
	m.mu.Lock()
	client, self, ready, st := m.client, m.self, m.state == StateReady, m.st
	m.mu.Unlock()
	if !ready || self == nil || self.ID <= 0 || st == nil || ctx.Err() != nil {
		return PeerProfile{}, ErrPeerProfileUnavailable
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self &&
			m.st == st && m.state == StateReady && m.logoutCleanup == 0
	}
	peer, err := st.GetPeer(key)
	if err != nil || peer.ID <= 0 || key != fmt.Sprintf("%s:%d", peer.Kind, peer.ID) || !current() {
		return PeerProfile{}, ErrPeerProfileUnavailable
	}
	cached := cachedPeerProfile(peer)
	result := cached
	if client != nil && !peer.Deleted {
		if live, ok := fetchPeerProfile(ctx, client.API(), peer, self.ID); ok {
			result = live
		}
		if !current() {
			return PeerProfile{}, ErrPeerProfileUnavailable
		}
		if peer.Kind == store.KindUser {
			// Updates can confirm deletion while a full-profile lookup is in
			// flight. The account's confirmed deletion wins over either the
			// previous cached identity or an older response from Telegram.
			peerNow, err := st.GetPeer(key)
			if err != nil {
				return PeerProfile{}, ErrPeerProfileUnavailable
			}
			if peerNow.Deleted {
				result = cachedPeerProfile(peerNow)
			}
		}
	}
	if result.Live && result.MemberCount != nil && *result.MemberCount > 0 {
		// A confirmed positive hint persists for the header. A failed write
		// costs only a stale hint. An already retired operation cannot enter
		// the store; a write admitted before logout drains before its wipe.
		admitted, _ := m.commitPeerProfileCount(current, func() error {
			return st.SetPeerMembers(key, result.MemberCount)
		})
		if !admitted {
			return PeerProfile{}, ErrPeerProfileUnavailable
		}
	}
	if !current() {
		return PeerProfile{}, ErrPeerProfileUnavailable
	}
	return result, nil
}

// This is the short local mutation boundary, not a network lease. As with pin
// and Vault commits, logout retires the session first and drains admitted
// writes before wiping. Never hold the manager mutex across SQLite.
func (m *Manager) commitPeerProfileCount(current func() bool, write func() error) (bool, error) {
	m.peerProfileCountCommitBarrier.RLock()
	defer m.peerProfileCountCommitBarrier.RUnlock()
	if !current() {
		return false, nil
	}
	return true, write()
}

func fetchPeerProfile(ctx context.Context, api peerProfileRPC, peer store.Peer, selfID int64) (PeerProfile, bool) {
	switch peer.Kind {
	case store.KindUser:
		var req tg.InputUserClass = &tg.InputUser{UserID: peer.ID, AccessHash: peer.AccessHash}
		if peer.ID == selfID {
			req = &tg.InputUserSelf{}
		}
		full, err := api.UsersGetFullUser(ctx, req)
		if err != nil || full == nil || full.FullUser.ID != peer.ID {
			return PeerProfile{}, false
		}
		for _, raw := range full.Users {
			u, ok := raw.(*tg.User)
			if !ok || u == nil || u.ID != peer.ID || u.Min {
				continue
			}
			if u.Deleted {
				return PeerProfile{Peer: peer.Key, Kind: "deleted", Live: true}, true
			}
			kind := "user"
			switch {
			case peer.ID == selfID:
				kind = "self"
			case u.Bot:
				kind = "bot"
			}
			about, _ := full.FullUser.GetAbout()
			if kind == "bot" && strings.TrimSpace(about) == "" {
				if info, ok := full.FullUser.GetBotInfo(); ok {
					id, hasID := info.GetUserID()
					if !hasID || id == peer.ID {
						about, _ = info.GetDescription()
					}
				}
			}
			photo, hasPhoto := u.Photo.(*tg.UserProfilePhoto)
			avatar := hasPhoto && photo != nil && photo.PhotoID != 0 && photo.PhotoID == peer.PhotoID
			out := PeerProfile{Peer: peer.Key, Kind: kind, Live: true,
				Name: profileText(u.FirstName+" "+u.LastName, 120, false), Username: profileUsername(u.Username),
				About: profileText(about, 1500, true), Contact: kind == "user" && u.Contact, Mutual: kind == "user" && u.Contact && u.MutualContact,
				Blocked: kind == "user" && full.FullUser.Blocked, Verified: u.Verified, Avatar: avatar,
				PeerID: strconv.FormatInt(peer.ID, 10)}
			// Do not promote a cached phone, a stranger's number, or a phone
			// omitted by Telegram. Require both known contact and fresh contact.
			if out.Contact && peer.Contact != nil && *peer.Contact {
				if phone, known := u.GetPhone(); known && peerProfilePhone.MatchString(phone) {
					out.Phone = "+" + strings.TrimPrefix(phone, "+")
				}
			}
			return out, true
		}
	case store.KindChat:
		full, err := api.MessagesGetFullChat(ctx, peer.ID)
		if err != nil || full == nil {
			return PeerProfile{}, false
		}
		info, ok := full.FullChat.(*tg.ChatFull)
		if !ok || info == nil || info.ID != peer.ID {
			return PeerProfile{}, false
		}
		for _, raw := range full.Chats {
			chat, ok := raw.(*tg.Chat)
			if !ok || chat == nil || chat.ID != peer.ID {
				continue
			}
			photo, hasPhoto := chat.Photo.(*tg.ChatPhoto)
			avatar := hasPhoto && photo != nil && photo.PhotoID != 0 && photo.PhotoID == peer.PhotoID
			return PeerProfile{Peer: peer.Key, Kind: "group", Name: profileText(chat.Title, 120, false),
				GroupCall: profileGroupCall(ctx, api, info),
				About:     profileText(info.About, 1500, true), MemberCount: profileCount(chat.ParticipantsCount, true),
				Avatar: avatar, Live: true, PeerID: strconv.FormatInt(peer.ID, 10)}, true
		}
	case store.KindChannel:
		full, err := api.ChannelsGetFullChannel(ctx, &tg.InputChannel{ChannelID: peer.ID, AccessHash: peer.AccessHash})
		if err != nil || full == nil {
			return PeerProfile{}, false
		}
		info, ok := full.FullChat.(*tg.ChannelFull)
		if !ok || info == nil || info.ID != peer.ID {
			return PeerProfile{}, false
		}
		for _, raw := range full.Chats {
			ch, ok := raw.(*tg.Channel)
			if !ok || ch == nil || ch.ID != peer.ID || ch.Min {
				continue
			}
			kind := "channel"
			if ch.Megagroup || ch.Gigagroup {
				kind = "supergroup"
			}
			count, hasCount := info.GetParticipantsCount()
			if !hasCount {
				count, hasCount = ch.GetParticipantsCount()
			}
			online, hasOnline := info.GetOnlineCount()
			photo, hasPhoto := ch.Photo.(*tg.ChatPhoto)
			avatar := hasPhoto && photo != nil && photo.PhotoID != 0 && photo.PhotoID == peer.PhotoID
			return PeerProfile{Peer: peer.Key, Kind: kind, Name: profileText(ch.Title, 120, false),
				GroupDefaults: groupDefaults(ch),
				GroupCall:     profileGroupCall(ctx, api, info),
				Username:      profileUsername(ch.Username), Verified: ch.Verified,
				About: profileText(info.About, 1500, true), MemberCount: profileCount(count, hasCount),
				OnlineCount: profileCount(online, hasOnline && kind == "supergroup"),
				Avatar:      avatar, Live: true, PeerID: strconv.FormatInt(peer.ID, 10)}, true
		}
	}
	return PeerProfile{}, false
}

func profileCount(value int, known bool) *int {
	if !known || value < 0 {
		return nil
	}
	return &value
}
