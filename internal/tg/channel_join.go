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
	channelJoined          ChannelJoinStatus = "joined"
	channelJoinPending     ChannelJoinStatus = "pending"
	channelJoinUnconfirmed ChannelJoinStatus = "unconfirmed"
)

var (
	errChannelJoin     = errors.New("Could not join this channel. Try again.")
	ErrJoinLimit       = errors.New("You have reached your Telegram channel limit. Leave another chat first.")
	ErrJoinRestricted  = errors.New("Telegram has restricted this account in this channel.")
	ErrJoinUnconfirmed = errors.New("Could not confirm membership. Reopen this channel to check.")
)

// channelJoinSession is guarded by Manager.mu. Only the current Telegram
// connection and identity can reserve or read its exact peer attempts.
// An empty status reserves an in-flight RPC. A pending request or a success
// awaiting membership proof remains reserved until a fresh membership read.
type channelJoinSession struct {
	client *telegram.Client
	selfID int64
	peers  map[string]ChannelJoinStatus
}

// updatesAskForApproval reports whether a join answer carries
// UpdatePendingJoinRequests naming this channel. On its own that update does
// not say whose request it describes, so it is read beside the membership
// check rather than instead of it: membership decides "joined", and this
// decides "waiting for an admin" rather than "unconfirmed" when the account is
// not in the channel yet.
func updatesAskForApproval(result tg.MessagesChatInviteJoinResultClass, channelID int64) bool {
	joined, ok := result.(*tg.MessagesChatInviteJoinResultOk)
	if !ok || joined == nil || joined.Updates == nil {
		return false
	}
	updates, ok := joined.Updates.(*tg.Updates)
	if !ok || updates == nil {
		return false
	}
	for _, update := range updates.Updates {
		pending, ok := update.(*tg.UpdatePendingJoinRequests)
		if !ok || pending == nil {
			continue
		}
		if channel, ok := pending.Peer.(*tg.PeerChannel); ok && channel != nil && channel.ChannelID == channelID {
			return true
		}
	}
	return false
}

// The membership read is the authoritative signal: it is asked of the channel
// itself and it fails closed. A successful envelope may include unrelated
// updates, so the pending signal is only consulted once membership has been
// asked and answered.
// joinedSelf asks the channel who this account is there. checked is false when
// the read itself failed, which is a different fact from "not a member": a
// failed read proves nothing and must not be read as a request waiting.
func joinedSelf(ctx context.Context, session *channelJoinSession, channel *tg.InputChannel) (member, checked bool) {
	result, err := session.client.API().ChannelsGetParticipant(ctx, &tg.ChannelsGetParticipantRequest{
		Channel: channel, Participant: &tg.InputPeerSelf{},
	})
	if err != nil || result == nil {
		return false, false
	}
	switch p := result.Participant.(type) {
	case *tg.ChannelParticipantSelf:
		return p != nil && p.UserID == session.selfID, true
	case *tg.ChannelParticipant:
		return p != nil && p.UserID == session.selfID, true
	case *tg.ChannelParticipantAdmin:
		return p != nil && p.UserID == session.selfID, true
	case *tg.ChannelParticipantCreator:
		return p != nil && p.UserID == session.selfID, true
	}
	// A participant record that names somebody else, or a left record, is a
	// real answer: the account is not in this channel.
	return false, true
}

func (m *Manager) channelJoinCurrent(s *channelJoinSession) bool {
	return s != nil && m.client == s.client && m.self != nil && m.self.ID == s.selfID &&
		m.state == StateReady && m.logoutCleanup == 0
}

// ChannelJoinPreview reports an acknowledged request or an unresolved join
// without another RPC. Neither state is permission to send messages.
func (m *Manager) ChannelJoinPreview(peer string) (pending, unconfirmed bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.channelJoinCurrent(m.channelJoin) {
		return false, false
	}
	status := m.channelJoin.peers[peer]
	return status == channelJoinPending, status == channelJoinUnconfirmed
}

// ChannelJoinPending is true only for Telegram's acknowledged request.
func (m *Manager) ChannelJoinPending(peer string) bool {
	pending, _ := m.ChannelJoinPreview(peer)
	return pending
}

// settleChannelJoinPending drops a remembered request once a fresh read of the
// channel shows this account is in it. The reservation only exists to stop a
// second click resending the same request; once the server says the account is
// a member it has done its job, and keeping it would leave the window locked
// for the rest of the run.
func (m *Manager) settleChannelJoinPending(peer string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.channelJoinCurrent(m.channelJoin) && m.channelJoin.peers[peer] != "" {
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
		m.channelJoin = &channelJoinSession{client: m.client, selfID: m.self.ID, peers: make(map[string]ChannelJoinStatus)}
	}
	session := m.channelJoin
	if status, known := session.peers[peerKey]; known || len(session.peers) >= 128 {
		m.mu.Unlock()
		switch status {
		case channelJoinPending:
			return channelJoinPending, nil
		case channelJoinUnconfirmed:
			return "", ErrJoinUnconfirmed
		}
		return "", errChannelJoin
	}
	session.peers[peerKey] = ""
	m.mu.Unlock()

	channel := &tg.InputChannel{ChannelID: peer.ID, AccessHash: peer.AccessHash}
	result, err := session.client.API().ChannelsJoinChannel(ctx, &tg.ChannelsJoinChannelRequest{Channel: channel})
	rpcErr, typed := tgerr.As(err)
	pending := typed && rpcErr != nil && rpcErr.Code == 400 && rpcErr.Message == "INVITE_REQUEST_SENT"
	joined, supported := result.(*tg.MessagesChatInviteJoinResultOk)
	accepted := err == nil && supported && joined != nil && joined.Updates != nil
	waiting := accepted && updatesAskForApproval(result, peer.ID)

	m.mu.Lock()
	current := m.channelJoin == session && m.channelJoinCurrent(session)
	switch {
	case current && pending:
		session.peers[peerKey] = channelJoinPending
	case current && accepted:
		// Keep the reservation during the membership check and dialog refresh.
	default:
		delete(session.peers, peerKey)
	}
	m.mu.Unlock()
	if !current {
		return "", errChannelJoin
	}
	if pending {
		if ctx.Err() != nil {
			return "", errChannelJoin
		}
		return channelJoinPending, nil
	}
	if !accepted {
		// Only typed refusals carry actionable information. A guard-bot
		// WebView is not a join, nor should RPC diagnostics reach the UI.
		if typed && rpcErr != nil && rpcErr.Code == 400 {
			switch rpcErr.Message {
			case "CHANNELS_TOO_MUCH":
				return "", ErrJoinLimit
			case "USER_BANNED_IN_CHANNEL":
				return "", ErrJoinRestricted
			}
		}
		if mapped := channelError(err); mapped == errChannelPrivate || mapped == errChannelInvalid {
			return "", mapped
		}
		return "", errChannelJoin
	}

	// Go will not take a two-value call as an operand, so the call stands on
	// its own and the context check happens before it.
	member, checked := false, false
	if ctx.Err() == nil {
		member, checked = joinedSelf(ctx, session, channel)
	}
	verified := ctx.Err() == nil && member
	m.mu.Lock()
	current = m.channelJoin == session && m.channelJoinCurrent(session)
	if !current || !verified || ctx.Err() != nil {
		if current && checked && waiting && ctx.Err() == nil {
			// The join was accepted and the answer names this channel's admin
			// queue, and the account is not in the channel yet. That is a
			// request waiting for approval, not an unknown outcome.
			session.peers[peerKey] = channelJoinPending
			m.mu.Unlock()
			return channelJoinPending, nil
		}
		// A read failure is not permission to submit the same join twice.
		if current {
			session.peers[peerKey] = channelJoinUnconfirmed
		}
		m.mu.Unlock()
		return "", ErrJoinUnconfirmed
	}
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(session.peers, peerKey)
	}()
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
