package tg

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/gotd/td/tg"
)

var ErrCallReminder = errors.New("could not confirm the scheduled call reminder")

type reminderRPC interface {
	PhoneToggleGroupCallStartSubscription(context.Context, *tg.PhoneToggleGroupCallStartSubscriptionRequest) (tg.UpdatesClass, error)
}

func (m *Manager) SetCallReminder(ctx context.Context, account, peer, revision string, want bool) error {
	s, err := m.joinRequestSession()
	if err != nil || account != strconv.FormatInt(s.selfID, 10) {
		return ErrCallReminder
	}
	return setCallReminder(ctx, s.client.API(), s.current, m.ChatPeerProfile, peer, revision, want)
}

// A subscription is a server notification preference. It must never create a
// media connection, request a participant list or submit a join payload.
func setCallReminder(ctx context.Context, api reminderRPC, current func() bool, load func(context.Context, string) (PeerProfile, error), peer, revision string, want bool) error {
	read := func() *ProfileGroupCall {
		if !current() || ctx.Err() != nil {
			return nil
		}
		p, err := load(ctx, peer)
		c := p.GroupCall
		if err != nil || !p.Live || p.Peer != peer || !current() || ctx.Err() != nil {
			return nil
		}
		if p.Kind != "group" && p.Kind != "supergroup" && p.Kind != "channel" {
			return nil
		}
		if c == nil || c.ref == nil || c.Reminder == nil || revision == "" ||
			c.Revision != revision || int64(c.Scheduled) <= time.Now().Unix() {
			return nil
		}
		return c
	}
	c := read()
	if c == nil {
		return ErrCallReminder
	}
	if *c.Reminder == want {
		return nil
	}
	if _, err := api.PhoneToggleGroupCallStartSubscription(ctx, &tg.PhoneToggleGroupCallStartSubscriptionRequest{Call: c.ref, Subscribed: want}); err != nil {
		return ErrCallReminder
	}
	if confirmed := read(); confirmed == nil || *confirmed.Reminder != want {
		return ErrCallReminder
	}
	return nil
}
