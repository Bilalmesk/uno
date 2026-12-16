package tg

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

type ChannelJoinStatus string

const (
	channelJoined      ChannelJoinStatus = "joined"
	channelJoinPending ChannelJoinStatus = "pending"
)

var errChannelJoin = errors.New("Could not join this channel. Try again.")

// channelJoinSession is guarded by Manager.mu. Only the current Telegram
// connection and identity can reserve or read its exact peer attempts.
// Entries are false in flight and true when Telegram confirmed a request.
type channelJoinSession struct {
	client *telegram.Client
	selfID int64
	peers  map[string]bool
}

// updatesAskForApproval reports whether a join answer says the account is
// waiting for an admin. Telegram sends UpdatePendingJoinRequests in that case,
// which is the only signal that a join has not taken effect yet.
func updatesAskForApproval(result tg.MessagesChatInviteJoinResultClass) bool {
	joined, ok := result.(*tg.MessagesChatInviteJoinResultOk)
	if !ok || joined == nil || joined.Updates == nil {
		return false
	}
	updates, ok := joined.Updates.(*tg.Updates)
	if !ok || updates == nil {
		return false
	}
	for _, update := range updates.Updates {
		if _, waiting := update.(*tg.UpdatePendingJoinRequests); waiting {
			return true
		}
	}
	return false
}

func (m *Manager) channelJoinCurrent(s *channelJoinSession) bool {
	return s != nil && m.client == s.client && m.self != nil && m.self.ID == s.selfID &&
		m.state == StateReady && m.logoutCleanup == 0
}

// ChannelJoinPending remembers an acknowledged request within this running
// session without doing another RPC. It is not a membership or access signal.
func (m *Manager) ChannelJoinPending(peer string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.channelJoinCurrent(m.channelJoin) && m.channelJoin.peers[peer]
}

// settleChannelJoinPending drops a remembered request once a fresh read of the
// channel shows this account is in it. The reservation only exists to stop a
// second click resending the same request; once the server says the account is
// a member it has done its job, and keeping it would leave the window locked
// for the rest of the run.
func (m *Manager) settleChannelJoinPending(peer string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.channelJoinCurrent(m.channelJoin) {
		delete(m.channelJoin.peers, peer)
	}
}

// JoinChannel is called only by the explicit Join button. Read-only channel
// previews cannot send this RPC or become members through this result.
func (m *Manager) JoinChannel(ctx context.Context, peerKey string) (ChannelJoinStatus, error) {
	kind, rawID, ok := strings.Cut(peerKey, ":")
	id, idErr := strconv.ParseInt(rawID, 10, 64)
	if !ok || kind != "channel" || idErr != nil || id <= 0 || strconv.FormatInt(id, 10) != rawID {
		return "", errors.New("That link does not point at a channel.")
	}
	peer, err := m.st.GetPeer(peerKey)
	if err != nil || peer.Kind != store.KindChannel || peer.ID != id || peer.AccessHash == 0 {
		return "", errors.New("That channel is not available in this account.")
	}
	m.mu.Lock()
	if ctx.Err() != nil || m.client == nil || m.self == nil || m.self.ID <= 0 ||
		m.state != StateReady || m.logoutCleanup != 0 {
		m.mu.Unlock()
		return "", errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	if !m.channelJoinCurrent(m.channelJoin) {
		m.channelJoin = &channelJoinSession{client: m.client, selfID: m.self.ID, peers: make(map[string]bool)}
	}
	session := m.channelJoin
	if pending, known := session.peers[peerKey]; known || len(session.peers) >= 128 {
		m.mu.Unlock()
		if pending {
			return channelJoinPending, nil
		}
		return "", errChannelJoin
	}
	session.peers[peerKey] = false
	m.mu.Unlock()

	result, err := session.client.API().ChannelsJoinChannel(ctx, &tg.ChannelsJoinChannelRequest{
		Channel: &tg.InputChannel{ChannelID: peer.ID, AccessHash: peer.AccessHash},
	})
	rpcErr, typed := tgerr.As(err)
	pending := typed && rpcErr != nil && rpcErr.Code == 400 && rpcErr.Message == "INVITE_REQUEST_SENT"
	// A channel that only admits people with an admin's approval answers the
	// join with a pending-join update rather than an error. Reading it is what
	// keeps "joined" from being said about an account that is only waiting.
	if !pending {
		pending = updatesAskForApproval(result)
	}
	joined, supported := result.(*tg.MessagesChatInviteJoinResultOk)
	confirmed := err == nil && supported && joined != nil && joined.Updates != nil
	m.mu.Lock()
	current := m.channelJoin == session && m.channelJoinCurrent(session)
	switch {
	case current && pending:
		session.peers[peerKey] = true
	case current && confirmed:
		// Keep the reservation through the dialog refresh; a second click
		// from another view must not send the same request while this returns.
	default:
		delete(session.peers, peerKey)
	}
	m.mu.Unlock()
	// A pending answer can also arrive as an Ok result, so confirmed alone is
	// not enough: deleting the reservation here for a request that is only
	// waiting would unlock the window on the way out of the call that locked it.
	if current && confirmed && !pending {
		defer func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			delete(session.peers, peerKey)
		}()
	}
	if !current || ctx.Err() != nil {
		return "", errChannelJoin
	}
	if pending {
		return channelJoinPending, nil
	}
	if err != nil {
		return "", channelError(err)
	}
	if !confirmed {
		// A guard-bot WebView is not a join. It does not gain access in Uno.
		return "", errChannelJoin
	}
	// A failed dialog refresh must not turn membership into a join retry.
	if err := m.SyncDialogs(ctx); err == nil && m.hub != nil {
		m.hub.Publish(Event{Type: "dialogs"})
	}
	m.mu.Lock()
	current = m.channelJoin == session && m.channelJoinCurrent(session)
	m.mu.Unlock()
	if !current || ctx.Err() != nil {
		return "", errChannelJoin
	}
	return channelJoined, nil
}
