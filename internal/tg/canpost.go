package tg

import (
	"time"

	"github.com/gotd/td/tg"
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
//   - a channel the account left: no, whatever rights the object still carries.
//   - creator, or an admin with post_messages, may post in either kind.
//   - in a megagroup, banned_rights.send_messages means the opposite of its
//     name - set means this account may not send - and until_date bounds it.
//     Evaluate default_banned_rights as well; a text-only ban cannot mask an outright denial.
//   - a broadcast channel that reached this point has no post_messages, so: no.
//
// The answer is the store's own three-valued posting capability: nil is
// unknown, false is a known no, true is a known yes. Unknown keeps the
// composer, and a row that says nothing leaves an answer already known alone.
func canPostFrom(c *tg.Channel, now time.Time) *bool {
	if c == nil {
		return nil
	}
	if c.Min {
		return nil
	}
	// A channel the account has left takes no message from it, whatever rights
	// the object still carries from before.
	if c.Left {
		return canPostAnswer(false)
	}
	if c.Creator {
		return canPostAnswer(true)
	}
	// An anonymous admin still posts through post_messages; nothing extra. The
	// rights count only when the object says it carries them: a zero-value
	// admin_rights field is not a grant.
	if rights, ok := c.GetAdminRights(); ok && rights.PostMessages {
		return canPostAnswer(true)
	}
	if c.Megagroup {
		// Check both outright send denials before deciding that the composer
		// remains useful. A plain-text-only restriction on either source does
		// not authorize sending over an outright denial on the other.
		if banned, ok := c.GetBannedRights(); ok && !restrictionExpired(banned.UntilDate, now) && banned.SendMessages {
			return canPostAnswer(false)
		}
		if banned, ok := c.GetDefaultBannedRights(); ok && !restrictionExpired(banned.UntilDate, now) && banned.SendMessages {
			return canPostAnswer(false)
		}
		// A text-only ban leaves media controls useful. Telegram still makes
		// the authoritative mode-specific decision when a message is sent.
		return canPostAnswer(true)
	}
	return canPostAnswer(false)
}

// canPostAnswer is the pointer the peer row stores: a value, not a nil.
func canPostAnswer(v bool) *bool { return &v }

// restrictionExpired reports whether a restriction's until_date has passed. A
// zero means the restriction has no end, which is not the same as expired.
func restrictionExpired(until int, now time.Time) bool {
	return until != 0 && int64(until) <= now.Unix()
}
