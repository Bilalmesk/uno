// Package dialogoutcome names what is known about a dialog action that did not
// confirm.
//
// A chat action can fail in three different ways and they are not the same news:
// Telegram refused it and nothing changed, Telegram may have applied it and the
// confirmation is what went missing, or nothing was attempted because the chat
// could not be read first. Collapsing all three into one sentence tells a person
// nothing they can act on, so the core says which one happened and the interface
// chooses the words.
//
// The reasons are stable codes, not sentences: they cross the API and the
// interface translates them, so a code must not be renamed without changing the
// interface in the same commit.
package dialogoutcome

import (
	"errors"

	"github.com/gotd/td/tgerr"
)

// Outcome is what is known about an action that did not report success.
type Outcome string

const (
	// Refused means Telegram answered with an error: the change was not made.
	Refused Outcome = "refused"
	// Unverified means the request was sent and Telegram accepted it, but the
	// state that would confirm it could not be read back. It may have happened.
	Unverified Outcome = "unverified"
	// Stale means the action was not attempted: the chat could not be read
	// before the request, so there was nothing to change against.
	Stale Outcome = "stale"
)

// Stable reason codes. The interface maps each one to its own sentence; an
// empty Reason means Telegram named a failure this build does not know.
const (
	ReasonPinLimit       = "pin_limit"
	ReasonEmptyChat      = "empty_chat"
	ReasonChatPrivate    = "chat_private"
	ReasonPeerInvalid    = "peer_invalid"
	ReasonAdminRequired  = "admin_required"
	ReasonWriteForbidden = "write_forbidden"
)

// Error carries an outcome and, for a refusal, the reason Telegram gave.
type Error struct {
	Outcome Outcome
	Reason  string
	err     error
}

// Error keeps the sentence the rest of the program already produced, so a
// surface that does not read the outcome sees exactly what it saw before.
func (e *Error) Error() string {
	if e == nil || e.err == nil {
		return ""
	}
	return e.err.Error()
}

func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.err
}

// Refusal wraps a failure Telegram answered with, keeping the reason when the
// name is one this build knows.
//
// The sentence and the cause are separate arguments because they are usually
// separate values: the caller has already turned Telegram's error into words a
// person can read, and that sentence no longer carries the name the reason is
// taken from. Reading the reason off the sentence would have found nothing and
// reported a named refusal with no reason at all.
func Refusal(sentence, cause error) error {
	if sentence == nil {
		return nil
	}
	return &Error{Outcome: Refused, Reason: ReasonFor(cause), err: sentence}
}

// Uncertain wraps a failure where the request may have been applied.
func Uncertain(cause error) error {
	if cause == nil {
		return nil
	}
	return &Error{Outcome: Unverified, err: cause}
}

// Unread wraps a failure that happened before anything was sent.
func Unread(cause error) error {
	if cause == nil {
		return nil
	}
	return &Error{Outcome: Stale, err: cause}
}

// Of reports the outcome a failure carries, if it carries one.
func Of(err error) (*Error, bool) {
	var target *Error
	if errors.As(err, &target) && target != nil {
		return target, true
	}
	return nil, false
}

// ReasonFor maps a refusal to its stable code. The pin names come from
// messages.toggleDialogPin's documented errors; the rest are the generic
// refusals a chat action can meet. An unknown failure returns an empty code so
// the interface says only what it can stand behind.
func ReasonFor(cause error) string {
	switch {
	case cause == nil:
		return ""
	case tgerr.Is(cause, "PINNED_DIALOGS_TOO_MUCH"):
		return ReasonPinLimit
	case tgerr.Is(cause, "PEER_HISTORY_EMPTY"):
		return ReasonEmptyChat
	case tgerr.Is(cause, "CHANNEL_PRIVATE"):
		return ReasonChatPrivate
	case tgerr.Is(cause, "PEER_ID_INVALID", "CHANNEL_INVALID"):
		return ReasonPeerInvalid
	case tgerr.Is(cause, "CHAT_ADMIN_REQUIRED", "CHAT_ADMIN_INVITE_REQUIRED"):
		return ReasonAdminRequired
	case tgerr.Is(cause, "CHAT_WRITE_FORBIDDEN"):
		return ReasonWriteForbidden
	}
	return ""
}
