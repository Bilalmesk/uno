package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tgerr"
)

// Every way a directory search can end has a name, because the page shows the
// name. The sentence it used to show was one line for all of them, which is why
// a refusal and a call that never answered looked identical to the person
// pressing the button.
func TestPublicSearchFailureNamesEachState(t *testing.T) {
	for _, tc := range []struct {
		name   string
		err    error
		code   string
		detail string
	}{
		{"a flood wait typed by the manager", &WaitError{D: 3e9}, SearchFlood, ""},
		{"a flood wait straight from Telegram", tgerr.New(420, "FLOOD_WAIT_42"), SearchFlood, ""},
		{"a premium flood", tgerr.New(420, "FLOOD_PREMIUM_WAIT_5"), SearchFlood, ""},
		{"the handler's own deadline", context.DeadlineExceeded, SearchTimeout, ""},
		{"a cancelled request", context.Canceled, SearchTimeout, ""},
		{"no session to ask", ErrPublicSearchOffline, SearchOffline, ""},
		{"an inter-DC failure", tgerr.New(503, "Timeout"), SearchNoAnswer, "RPC -503"},
		{"a call that failed inside Telegram", tgerr.New(400, "INTERDC_X_CALL_ERROR"), SearchNoAnswer, "RPC INTERDC_X_CALL_ERROR"},
		{"a named refusal", tgerr.New(400, "CHANNEL_PRIVATE"), SearchRefused, "RPC CHANNEL_PRIVATE"},
		{"a username that could not be looked up",
			&UsernameLookupError{tgerr.New(400, "USERNAME_INVALID")}, SearchUsername, "RPC USERNAME_INVALID"},
		{"a transport error with no Telegram code", errors.New("dial tcp 149.154.167.51:443: i/o timeout"), SearchRefused, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, detail := PublicSearchFailure(tc.err)
			if code != tc.code || detail != tc.detail {
				t.Fatalf("got %q / %q, want %q / %q", code, detail, tc.code, tc.detail)
			}
			// Only the network class is worth a second attempt. A refusal, a
			// flood wait and an offline session do not improve by asking again,
			// and asking again during a flood makes the wait longer.
			wantRetry := tc.code == SearchNoAnswer
			if got := PublicSearchRetryable(code); got != wantRetry {
				t.Fatalf("%s: retryable=%v, want %v", tc.code, got, wantRetry)
			}
		})
	}
	if code, detail := PublicSearchFailure(nil); code != "" || detail != "" {
		t.Fatalf("no error names no state: %q / %q", code, detail)
	}
}
