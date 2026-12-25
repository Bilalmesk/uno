package tg

import (
	"context"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// OldestAnchor is deliberately a discovery hint, not proof that the reader
// reached the beginning. The caller must live-refill the ordinary candidate
// for the same account and chat before showing it. Service/migration,
// unavailable and incomplete histories must keep the existing partial fallback.
type OldestAnchor struct {
	Kind string `json:"kind"`
	ID   int    `json:"id,omitempty"`
}

// DiscoverOldestAnchor asks for one raw history row. This never writes a
// message, advances a cursor or acknowledges a read. In particular local
// cache rows cannot turn an empty or foreign reply into an oldest anchor.
func (m *Manager) DiscoverOldestAnchor(ctx context.Context, key string) (OldestAnchor, error) {
	scope := m.vaultScope()
	client, live := m.linkReadSession(ctx)
	current := func() bool { return live() && m.vaultScopeCurrent(scope) }
	if client == nil || !current() {
		return OldestAnchor{}, errStaleLinkRead
	}
	ip, err := m.messagePeer(key)
	if err != nil {
		return OldestAnchor{}, err
	}
	res, err := m.historyRead(ctx, client.API(), &tg.MessagesGetHistoryRequest{
		Peer: ip, OffsetID: 1, AddOffset: -1, Limit: 1,
	}, current)
	if err != nil {
		return OldestAnchor{}, err
	}
	if !current() {
		return OldestAnchor{}, errStaleLinkRead
	}
	return oldestAnchorFromResponse(res, key), nil
}

func oldestAnchorFromResponse(res tg.MessagesMessagesClass, key string) OldestAnchor {
	unconfirmed := OldestAnchor{Kind: "unconfirmed"}
	var raw []tg.MessageClass
	// An incomplete/not-modified reply is not a raw candidate.
	switch page := res.(type) {
	case *tg.MessagesMessages:
		if page != nil {
			raw = page.Messages
		}
	case *tg.MessagesMessagesSlice:
		if page != nil {
			raw = page.Messages
		}
	case *tg.MessagesChannelMessages:
		if page != nil {
			raw = page.Messages
		}
	}
	if len(raw) != 1 {
		return unconfirmed
	}
	switch row := raw[0].(type) {
	case *tg.Message:
		if row != nil && row.ID > 0 && oldestExactPeer(row.PeerID, key) {
			return OldestAnchor{Kind: "candidate", ID: row.ID}
		}
	case *tg.MessageService:
		if row != nil && row.ID > 0 && oldestExactPeer(row.PeerID, key) {
			// A migration or service-only edge does not establish an
			// ordinary renderable beginning. No jump ID is exposed.
			return OldestAnchor{Kind: "service-boundary"}
		}
	}
	return unconfirmed
}

func oldestExactPeer(peer tg.PeerClass, key string) bool {
	// PeerKey expects decoded nonnil concrete pointers. Reject absent
	// or typed-nil peers rather than treating them as this conversation.
	switch p := peer.(type) {
	case *tg.PeerUser:
		if p == nil || p.UserID <= 0 {
			return false
		}
	case *tg.PeerChat:
		if p == nil || p.ChatID <= 0 {
			return false
		}
	case *tg.PeerChannel:
		if p == nil || p.ChannelID <= 0 {
			return false
		}
	default:
		return false
	}
	actual, ok := PeerKey(peer)
	return ok && actual == key
}

// RefillOldestAnchor is the second, explicitly live step. The discovery
// response is a hint and may have outlived its connection. Do not use a
// cached around result when offline, retired, hidden or missing.
func (m *Manager) RefillOldestAnchor(ctx context.Context, key string, id int) ([]store.Message, error) {
	scope := m.vaultScope()
	client, live := m.linkReadSession(ctx)
	current := func() bool { return live() && m.vaultScopeCurrent(scope) }
	if client == nil || !current() || id <= 0 {
		return nil, errStaleLinkRead
	}
	rows, err := m.historyAroundPage(ctx, client.API(), key, id, current)
	if err != nil {
		return nil, err
	}
	if !current() {
		return nil, errStaleLinkRead
	}
	for _, row := range rows {
		if row.PeerKey == key && row.MsgID == id && !row.Hidden && !row.Deleted && row.MediaKind != "service" {
			return rows, nil
		}
	}
	return nil, nil
}
