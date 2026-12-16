package tg

import (
	"context"
	"errors"
	"strings"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// ChatInvitePreview holds only the consent-relevant information known to
// Telegram. The private invite token is never returned to the frontend.
type ChatInvitePreview struct {
	Title         string `json:"title"`
	Type          string `json:"type"`
	RequestNeeded bool   `json:"request_needed"`
	// The rest of what the invite itself says about the chat. A scam channel's
	// invite is the one screen where the badge matters most, so dropping it
	// makes a scam indistinguishable from a real channel.
	Participants int  `json:"participants"`
	Verified     bool `json:"verified"`
	Scam         bool `json:"scam"`
	Fake         bool `json:"fake"`
	HasPhoto     bool `json:"has_photo"`
}

type ChatInviteResult struct {
	Peer    string
	Preview *ChatInvitePreview
	Status  string
}

type chatInviteRPC interface {
	MessagesCheckChatInvite(context.Context, string) (tg.ChatInviteClass, error)
	MessagesImportChatInvite(context.Context, string) (tg.MessagesChatInviteJoinResultClass, error)
}

var (
	errCheckInvite       = errors.New("Telegram could not check this invite.")
	errInviteExpired     = errors.New("This Telegram invite is invalid or has expired.")
	errInviteUnavailable = errors.New("This invite needs a Telegram step Uno does not support.")
	errInvitePaid        = errors.New("Uno does not support joining with a Telegram Stars subscription.")
	errInviteChanged     = errors.New("This invite changed. Close this card and open the link again.")
	errInviteJoin        = errors.New("Could not confirm the join. Check your chats before trying again.")
	errInviteChannelCap  = errors.New("This account is in as many channels as Telegram allows. Leave one, then try again.")
	errInviteGroupCap    = errors.New("This account is in as many groups as Telegram allows. Leave one, then try again.")
)

// ResolveChatInvite is read-only unless an exact preview was explicitly
// confirmed. It never asks a browser or WebView to continue an invite.
func (m *Manager) ResolveChatInvite(ctx context.Context, hash string, confirmed *ChatInvitePreview) (ChatInviteResult, error) {
	m.mu.Lock()
	client, self := m.client, m.self
	m.mu.Unlock()
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && client != nil && self != nil && self.ID > 0 &&
			m.client == client && m.self == self && m.state == StateReady
	}
	if !current() {
		return ChatInviteResult{}, errCheckInvite
	}
	result, member, err := checkChatInvite(ctx, client.API(), hash, confirmed, current)
	if err != nil {
		return ChatInviteResult{}, err
	}
	if member.Key != "" {
		if err := m.st.UpsertPeer(member); err != nil {
			return ChatInviteResult{}, errCheckInvite
		}
		result.Peer = member.Key
	}
	if result.Status == "joined" {
		// Telegram accepted the join. A later dialog refresh failure must not
		// make someone resubmit an already completed request.
		_ = m.SyncDialogs(ctx)
		if m.hub != nil {
			m.hub.Publish(Event{Type: "dialogs"})
		}
	}
	return result, nil
}

func checkChatInvite(ctx context.Context, rpc chatInviteRPC, hash string, confirmed *ChatInvitePreview,
	current func() bool,
) (ChatInviteResult, store.Peer, error) {
	empty, noPeer := ChatInviteResult{}, store.Peer{}
	if !current() || !linkToken.MatchString(hash) {
		return empty, noPeer, errCheckInvite
	}
	checked, err := rpc.MessagesCheckChatInvite(ctx, hash)
	if !current() {
		return empty, noPeer, errCheckInvite
	}
	if err != nil {
		return empty, noPeer, inviteError(err, errCheckInvite)
	}
	switch v := checked.(type) {
	case *tg.ChatInviteAlready:
		if v != nil {
			if member, ok := accessibleInvitePeer(v.Chat); ok {
				return empty, member, nil
			}
		}
	case *tg.ChatInvite:
		if v == nil {
			return empty, noPeer, errInviteUnavailable
		}
		_, pricing := v.GetSubscriptionPricing()
		_, paymentForm := v.GetSubscriptionFormID()
		if pricing || paymentForm || !v.SubscriptionPricing.Zero() || v.SubscriptionFormID != 0 {
			return empty, noPeer, errInvitePaid
		}
		kind := "group"
		if v.Broadcast || (v.Channel && !v.Megagroup) {
			kind = "channel"
		}
		preview := ChatInvitePreview{
			Title:         strings.TrimSpace(v.Title),
			Type:          kind,
			RequestNeeded: v.RequestNeeded,
			Participants:  v.ParticipantsCount,
			Verified:      v.Verified,
			Scam:          v.Scam,
			Fake:          v.Fake,
		}
		// The invite carries a PhotoClass, whose non-empty implementation is
		// *tg.Photo. A photo with no file id is no photo.
		if photo, ok := v.Photo.(*tg.Photo); ok && photo != nil && photo.ID != 0 {
			preview.HasPhoto = true
		}
		if confirmed == nil {
			return ChatInviteResult{Preview: &preview}, noPeer, nil
		}
		// Check again at the point of action. Consent to request approval
		// is not consent to join immediately (or to a changed name/type).
		if *confirmed != preview || !current() {
			return empty, noPeer, errInviteChanged
		}
		joined, err := rpc.MessagesImportChatInvite(ctx, hash)
		if !current() {
			return empty, noPeer, errInviteJoin
		}
		if tgerr.Is(err, "INVITE_REQUEST_SENT") {
			return ChatInviteResult{Status: "pending"}, noPeer, nil
		}
		if err != nil {
			return empty, noPeer, inviteError(err, errInviteJoin)
		}
		switch v := joined.(type) {
		case *tg.MessagesChatInviteJoinResultOk:
			if v != nil && v.Updates != nil {
				return ChatInviteResult{Status: "joined"}, noPeer, nil
			}
		case *tg.MessagesChatInviteJoinResultWebView:
			return empty, noPeer, errInviteUnavailable
		}
		return empty, noPeer, errInviteJoin
	}
	// A temporary peek is not membership, and Uno cannot guarantee the
	// access-expiry semantics of an ordinary chat view.
	return empty, noPeer, errInviteUnavailable
}

func inviteError(err, fallback error) error {
	switch {
	case tgerr.Is(err, "INVITE_HASH_EMPTY", "INVITE_HASH_EXPIRED", "INVITE_HASH_INVALID"):
		return errInviteExpired
	case tgerr.Is(err, "STARS_PAYMENT_REQUIRED"):
		return errInvitePaid
	// These two are not something a retry can fix, so they must not read like a
	// failure that might work next time.
	case tgerr.Is(err, "CHANNELS_TOO_MUCH"):
		return errInviteChannelCap
	case tgerr.Is(err, "USERS_TOO_MUCH"):
		return errInviteGroupCap
	}
	return fallback
}

func accessibleInvitePeer(chat tg.ChatClass) (store.Peer, bool) {
	switch v := chat.(type) {
	case *tg.Chat:
		if v != nil && v.ID > 0 && !v.Left && !v.Deactivated && v.MigratedTo == nil {
			return peerFromChat(v), true
		}
	case *tg.Channel:
		if v != nil && v.ID > 0 && !v.Left && !v.Min && v.AccessHash != 0 {
			return peerFromChannel(v), true
		}
	}
	return store.Peer{}, false
}
