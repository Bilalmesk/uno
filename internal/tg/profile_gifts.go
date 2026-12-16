package tg

import (
	"context"
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

const profileGiftLimit = 6

var ErrProfileGiftsUnavailable = errors.New("Profile gifts could not be loaded.")

// This is the whole display payload. No owner, sender, message, media
// reference, payment data, gift identifier, inventory count or cursor.
type ProfileGiftTile struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
}

type ProfileGiftPreview struct {
	Peer  string            `json:"peer"`
	Gifts []ProfileGiftTile `json:"gifts"`
}

type profileGiftRPC interface {
	PaymentsGetSavedStarGifts(context.Context, *tg.PaymentsGetSavedStarGiftsRequest) (*tg.PaymentsSavedStarGifts, error)
}

type profileGiftPeer struct {
	kind     string
	id, hash int64
	self     bool
}

func (p profileGiftPeer) input() tg.InputPeerClass {
	if p.id <= 0 {
		return nil
	}
	switch {
	case p.self && p.kind == store.KindUser:
		return &tg.InputPeerSelf{}
	case p.kind == store.KindUser && p.hash != 0:
		return &tg.InputPeerUser{UserID: p.id, AccessHash: p.hash}
	case p.kind == store.KindChannel && p.hash != 0:
		return &tg.InputPeerChannel{ChannelID: p.id, AccessHash: p.hash}
	}
	return nil
}

func (m *Manager) profileGiftTarget(key string, selfID int64) (profileGiftPeer, error) {
	if selfID > 0 && key == fmt.Sprintf("user:%d", selfID) {
		return profileGiftPeer{kind: store.KindUser, id: selfID, self: true}, nil
	}
	peer, err := m.st.GetPeer(key)
	if err != nil {
		return profileGiftPeer{}, ErrProfileGiftsUnavailable
	}
	return knownProfileGiftPeer(key, peer)
}

func knownProfileGiftPeer(key string, peer store.Peer) (profileGiftPeer, error) {
	if peer.ID <= 0 || peer.AccessHash == 0 || peer.Self || peer.Deleted || peer.Bot || peer.Group ||
		key != peer.Key || key != fmt.Sprintf("%s:%d", peer.Kind, peer.ID) ||
		(peer.Kind != store.KindUser && peer.Kind != store.KindChannel) {
		return profileGiftPeer{}, ErrProfileGiftsUnavailable
	}
	return profileGiftPeer{kind: peer.Kind, id: peer.ID, hash: peer.AccessHash}, nil
}

// ChatProfileGifts requests a short preview for a known peer in the current
// account and projects it in memory. Neither the envelope nor the displayed
// gifts go to the account store.
func (m *Manager) ChatProfileGifts(ctx context.Context, key string) (ProfileGiftPreview, error) {
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady
	var selfID int64
	if self != nil {
		selfID = self.ID
	}
	m.mu.Unlock()
	if client == nil || selfID <= 0 || !ready || ctx.Err() != nil {
		return ProfileGiftPreview{}, ErrProfileGiftsUnavailable
	}
	peer, err := m.profileGiftTarget(key, selfID)
	if err != nil {
		return ProfileGiftPreview{}, ErrProfileGiftsUnavailable
	}
	current := func() bool {
		m.mu.Lock()
		same := m.client == client && m.self == self && m.state == StateReady
		m.mu.Unlock()
		if !same || ctx.Err() != nil {
			return false
		}
		// In particular, do not revive a known user who was deleted or
		// changed eligibility while the request was in flight.
		latest, err := m.profileGiftTarget(key, selfID)
		return err == nil && peer == latest
	}
	return fetchProfileGifts(ctx, client.API(), key, peer, current)
}

func fetchProfileGifts(ctx context.Context, api profileGiftRPC, key string, peer profileGiftPeer,
	current func() bool,
) (ProfileGiftPreview, error) {
	input := peer.input()
	if ctx.Err() != nil || !current() || input == nil {
		return ProfileGiftPreview{}, ErrProfileGiftsUnavailable
	}
	// Despite the method name, unsaved items can be returned to the owner
	// or a managed channel. Never fetch those items or follow pagination.
	// https://core.telegram.org/method/payments.getSavedStarGifts
	res, err := api.PaymentsGetSavedStarGifts(ctx, &tg.PaymentsGetSavedStarGiftsRequest{
		Peer: input, ExcludeUnsaved: true, ExcludeHosted: true, Limit: profileGiftLimit,
	})
	if err != nil || res == nil || res.Count < 0 || ctx.Err() != nil || !current() {
		return ProfileGiftPreview{}, ErrProfileGiftsUnavailable
	}
	out := ProfileGiftPreview{Peer: key, Gifts: make([]ProfileGiftTile, 0, profileGiftLimit)}
	for i := 0; i < len(res.Gifts) && i < profileGiftLimit; i++ {
		if tile, ok := profileGiftTile(res.Gifts[i], peer); ok {
			out.Gifts = append(out.Gifts, tile)
		}
	}
	// A discarded or incomplete page is not proof of an empty profile.
	// Do not return the server count or cursor: they are not preview data.
	if len(out.Gifts) == 0 && (len(res.Gifts) != 0 || res.Count != 0 || res.NextOffset != "") {
		return ProfileGiftPreview{}, ErrProfileGiftsUnavailable
	}
	return out, nil
}

func profileGiftTile(saved tg.SavedStarGift, peer profileGiftPeer) (ProfileGiftTile, bool) {
	empty := ProfileGiftTile{}
	if saved.Unsaved || saved.Refunded || saved.Date <= 0 {
		return empty, false
	}
	switch v := saved.Gift.(type) {
	case *tg.StarGift:
		if v == nil || v.ID <= 0 {
			return empty, false
		}
		// Require the real Telegram sticker record even though this preview
		// does not fetch or serialize the document itself.
		sticker, ok := v.Sticker.(*tg.Document)
		if !ok || sticker == nil || sticker.ID <= 0 {
			return empty, false
		}
		title, _ := v.GetTitle()
		if !utf8.ValidString(title) {
			return empty, false
		}
		return ProfileGiftTile{Kind: "gift", Title: profileText(title, 80, false)}, true
	case *tg.StarGiftUnique:
		if v == nil || v.ID <= 0 || v.GiftID <= 0 || v.Burned ||
			v.HostID != nil || v.OwnerAddress != "" || v.GiftAddress != "" || !utf8.ValidString(v.Title) ||
			!matchesGiftOwner(v.OwnerID, v.OwnerName, peer) {
			return empty, false
		}
		title := profileText(v.Title, 80, false)
		if title == "" {
			return empty, false
		}
		return ProfileGiftTile{Kind: "collectible", Title: title}, true
	}
	return empty, false
}

func matchesGiftOwner(owner tg.PeerClass, name string, target profileGiftPeer) bool {
	switch v := owner.(type) {
	case nil:
		// Some Telegram replies omit ownership. Rely on the filter only
		// when no alternate owner is provided.
		return name == ""
	case *tg.PeerUser:
		return v != nil && target.kind == store.KindUser && v.UserID == target.id
	case *tg.PeerChannel:
		return v != nil && target.kind == store.KindChannel && v.ChannelID == target.id
	}
	return false
}
