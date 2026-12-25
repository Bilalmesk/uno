package tg

import (
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// canPostFrom answers whether this account may send a message in a channel,
// from the rights Telegram put on the channel object.
//
// The three-valued answer matters more than the mapping. A channel object with
// no rights on it - a min object, or a row from a dialog list - has to answer
// unknown, because taking its silence for a "no" would take the composer away
// from a channel the account administers. Only a known "no" hides the field.
//
// The rules, in the order they decide:
//   - a min object carries no rights at all: unknown.
//   - creator, or an admin with post_messages, may post in either kind.
//   - a channel the account left that requires joining first: no.
//   - in a megagroup, banned_rights.send_messages means the opposite of its
//     name - set means this account may not send - and until_date bounds it.
//     With no personal rights, default_banned_rights decides the same way.
//   - a broadcast channel that reached this point has no post_messages, so: no.
func canPostFrom(c *tg.Channel, now time.Time) store.CanPost {
	if c == nil {
		return store.CanPostUnknown
	}
	if c.Min {
		return store.CanPostUnknown
	}
	if c.Creator {
		return store.CanPostYes
	}
	// An anonymous admin still posts through post_messages; nothing extra.
	if c.AdminRights.PostMessages {
		return store.CanPostYes
	}
	if c.Left && c.JoinToSend {
		return store.CanPostNo
	}
	if c.Megagroup {
		banned, hasBanned := c.GetBannedRights()
		if hasBanned && banned.SendMessages {
			if !restrictionExpired(banned.UntilDate, now) {
				return store.CanPostNo
			}
		} else if d, ok := c.GetDefaultBannedRights(); ok && d.SendMessages {
			if !restrictionExpired(d.UntilDate, now) {
				return store.CanPostNo
			}
		}
		return store.CanPostYes
	}
	return store.CanPostNo
}

// restrictionExpired reports whether a restriction's until_date has passed. A
// zero means the restriction has no end, which is not the same as expired.
func restrictionExpired(until int, now time.Time) bool {
	return until != 0 && int64(until) <= now.Unix()
}
