package tg

import (
	"context"
	"errors"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// JoinChannel subscribes this account to a public channel it is previewing.
//
// It is deliberately the only path that turns a preview into membership: the
// read that opens a public channel cannot join it (its RPC interface has no
// join method), so the window's Join button is what joins, and only when a
// person presses it.
func (m *Manager) JoinChannel(ctx context.Context, peerKey string) error {
	kind, _, ok := strings.Cut(peerKey, ":")
	if !ok || kind != "channel" {
		return errors.New("That link does not point at a channel.")
	}
	m.mu.Lock()
	client := m.client
	m.mu.Unlock()
	if client == nil {
		return errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	peer, err := m.st.GetPeer(peerKey)
	if err != nil || peer.Kind != store.KindChannel || peer.ID == 0 || peer.AccessHash == 0 {
		return errors.New("That channel is not available in this account.")
	}
	if _, err := client.API().ChannelsJoinChannel(ctx, &tg.ChannelsJoinChannelRequest{
		Channel: &tg.InputChannel{ChannelID: peer.ID, AccessHash: peer.AccessHash},
	}); err != nil {
		return channelError(err)
	}
	// Membership is the server's now. A failed list refresh must not turn a
	// successful join into an error the window would offer to retry.
	if err := m.SyncDialogs(ctx); err == nil && m.hub != nil {
		m.hub.Publish(Event{Type: "dialogs"})
	}
	return nil
}
