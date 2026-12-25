package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
)

// Message effects: the animation Telegram plays over a chat when a message
// lands - a fire, confetti, a heart. The effect is chosen when the message is
// sent and travels as an id in the send request; it is not a property of the
// message that Uno draws, so nothing here changes the bubble. What a person
// picks is what the other side sees.
//
// The list is Telegram's, not Uno's: it changes as effects are added, and some
// entries need Premium on the account that sends them. Both facts come from
// messages.getAvailableEffects, which is why the page asks the core for the list
// rather than carrying one.

// MessageEffect is one entry in the picker.
type MessageEffect struct {
	ID       int64  `json:"id"`
	Emoticon string `json:"emoticon"`
	// Premium marks an effect the account cannot send without a subscription.
	// It is reported rather than hidden: a picker that silently drops entries
	// leaves the person wondering where the effect they saw went.
	Premium bool `json:"premium_required"`
}

// effectsAPI is the one call this feature makes, behind an interface so the
// parse can be tested without a connection. It matches the generated client
// exactly: the call answers the class, not the concrete type, because Telegram
// may answer "not modified" instead of a list.
type effectsAPI interface {
	MessagesGetAvailableEffects(ctx context.Context, hash int) (tg.MessagesAvailableEffectsClass, error)
}

// effectsFrom turns Telegram's answer into the picker's list. An entry with no
// id cannot be sent and is dropped; an entry with no emoticon is kept, because
// the effect still works and the id is a usable label.
func effectsFrom(res *tg.MessagesAvailableEffects) []MessageEffect {
	if res == nil {
		return nil
	}
	out := make([]MessageEffect, 0, len(res.Effects))
	for _, e := range res.Effects {
		if e.ID == 0 {
			continue
		}
		out = append(out, MessageEffect{ID: e.ID, Emoticon: e.Emoticon, Premium: e.PremiumRequired})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ErrNoEffects means Telegram returned no effect this account can use. The page
// shows that as "no effects" rather than as a failure.
var ErrNoEffects = errors.New("Telegram is not offering any message effects")

// Effects asks Telegram for the effects this account can send. It is not
// cached: the call is small, the list changes, and a stale list would offer an
// effect that no longer exists.
func (m *Manager) Effects(ctx context.Context) ([]MessageEffect, error) {
	if m.client == nil {
		return nil, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return effectsVia(ctx, m.client.API())
}

// effectsVia is Effects with the API as a parameter, so a test can answer it.
func effectsVia(ctx context.Context, api effectsAPI) ([]MessageEffect, error) {
	res, err := api.MessagesGetAvailableEffects(ctx, 0)
	if err != nil {
		return nil, err
	}
	// "Not modified" carries no list. With no cache to compare against, the
	// honest answer is that there is nothing to offer right now.
	list, ok := res.(*tg.MessagesAvailableEffects)
	if !ok {
		return nil, ErrNoEffects
	}
	out := effectsFrom(list)
	if len(out) == 0 {
		return nil, ErrNoEffects
	}
	return out, nil
}

// ErrEffectInvalid means the effect id handed to a send cannot be one Telegram
// issued. Ids are positive, so anything else is a caller's mistake and is
// refused before a message is put on the wire with it.
var ErrEffectInvalid = errors.New("that message effect is not valid")

// checkEffect is the gate every send passes through.
func checkEffect(id int64) error {
	if id < 0 {
		return ErrEffectInvalid
	}
	return nil
}
