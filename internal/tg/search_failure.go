package tg

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gotd/td/tgerr"
)

// A directory search fails in a few distinguishable ways, and the page has to
// say which one it was. "Could not search the public directory. Try again."
// was one sentence for all of them, so a refused request, a rate limit and a
// call that never answered looked identical to the person pressing the button -
// and told nobody, afterwards, what had happened. These codes are the states,
// and the detail beside them is short enough to read in a screenshot: a
// Telegram error type or an RPC number, never a Go error string, a path or an
// address.
const (
	// SearchOffline is the session not being ready to ask Telegram anything.
	SearchOffline = "search_offline"
	// SearchTimeout is the request outliving the handler's own deadline.
	SearchTimeout = "search_timeout"
	// SearchNoAnswer is the call failing inside Telegram's own network: the
	// inter-DC and -503 class, which a second attempt usually answers.
	SearchNoAnswer = "search_no_answer"
	// SearchRefused is Telegram answering with a named refusal.
	SearchRefused = "search_refused"
	// SearchFlood is the account being asked to wait.
	SearchFlood = "search_flood"
	// SearchUsername is an @name that could not be looked up. A different
	// answer from a directory search that did not run, because the person
	// typed a username and wants to know about that username.
	SearchUsername = "search_username"
)

// UsernameLookupError marks a failure of the exact-username lookup, so it is
// not reported as a directory search that failed.
type UsernameLookupError struct{ Err error }

func (e *UsernameLookupError) Error() string { return e.Err.Error() }
func (e *UsernameLookupError) Unwrap() error { return e.Err }

// PublicSearchFailure names the state a directory search ended in, and the
// short technical detail the page can show beside it.
func PublicSearchFailure(err error) (code, detail string) {
	if err == nil {
		return "", ""
	}
	var wait *WaitError
	if errors.As(err, &wait) {
		return SearchFlood, ""
	}
	if d, ok := tgerr.AsFloodWait(err); ok && d > 0 {
		return SearchFlood, ""
	}
	var lookup *UsernameLookupError
	if errors.As(err, &lookup) {
		return SearchUsername, rpcDetail(lookup.Err)
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		return SearchTimeout, ""
	case errors.Is(err, ErrPublicSearchOffline):
		return SearchOffline, ""
	}
	var t *tgerr.Error
	if errors.As(err, &t) {
		// A premium flood carries its own type name and is still a wait: the
		// account is being asked to stop, not refused.
		if strings.HasPrefix(t.Type, "FLOOD") {
			return SearchFlood, ""
		}
		if isNetworkFailure(t) {
			return SearchNoAnswer, rpcDetail(t)
		}
		return SearchRefused, rpcDetail(t)
	}
	return SearchRefused, ""
}

// isNetworkFailure is Telegram's own call failing between data centres, or a
// 5xx from the API: the request was fine and nothing was refused.
func isNetworkFailure(t *tgerr.Error) bool {
	return t.Code == 500 || t.Code == 503 ||
		strings.HasPrefix(t.Type, "INTERDC") || strings.HasPrefix(t.Type, "RPC_CALL_FAIL")
}

// PublicSearchRetryable reports whether asking once more can work. Only the
// class where Telegram's own network failed between data centres is worth a
// second attempt: a refusal, a flood wait and an offline session do not
// improve by asking again, and asking again during a flood makes it longer.
func PublicSearchRetryable(code string) bool { return code == SearchNoAnswer }

// rpcDetail is the part a person can read in a screenshot: the Telegram error
// type when there is one, otherwise the RPC number.
func rpcDetail(err error) string {
	var t *tgerr.Error
	if !errors.As(err, &t) {
		return ""
	}
	// A 5xx has no useful type name; the number is the thing to read.
	if t.Code >= 500 {
		return fmt.Sprintf("RPC %d", -t.Code)
	}
	if t.Type != "" {
		return "RPC " + t.Type
	}
	if t.Code != 0 {
		return fmt.Sprintf("RPC %d", -t.Code)
	}
	return ""
}
