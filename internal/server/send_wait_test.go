package server

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/tg"
)

// A send Telegram refuses for a while reaches the route in three shapes and
// only one of them was handled. Each is checked here by name, with a wrapped
// copy and a failure that is not a wait beside it, because a classifier that
// matches too much is as wrong as one that matches too little.
func TestSendWaitNamesTheWaitAndItsScope(t *testing.T) {
	upstream := errors.New("rpc failed")
	cases := []struct {
		name    string
		err     error
		seconds int64
		scope   string
		ok      bool
	}{
		{"manager wait", &tg.WaitError{D: 30 * time.Second}, 30, "account", true},
		{"manager wait rounds up", &tg.WaitError{D: 1500 * time.Millisecond}, 2, "account", true},
		{"raw flood wait", tgerr.New(420, "FLOOD_WAIT_30"), 30, "account", true},
		{"wrapped flood wait", fmt.Errorf("send: %w", tgerr.New(420, "FLOOD_WAIT_30")), 30, "account", true},
		{"slow mode is the chat, not the account", &tgerr.Error{Code: 420, Type: "SLOWMODE_WAIT", Argument: 60}, 60, "peer", true},
		{"slow mode with no seconds names nothing", &tgerr.Error{Code: 420, Type: "SLOWMODE_WAIT"}, 0, "", false},
		{"an ordinary failure is not a wait", fmt.Errorf("%w: boom", upstream), 0, "", false},
		{"a bad request is not a wait", tgerr.New(400, "MESSAGE_EMPTY"), 0, "", false},
		{"a zero manager wait is not a wait", &tg.WaitError{}, 0, "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			seconds, scope, ok := sendWait(c.err)
			if ok != c.ok || seconds != c.seconds || scope != c.scope {
				t.Fatalf("sendWait(%v) = %d, %q, %t; want %d, %q, %t", c.err, seconds, scope, ok, c.seconds, c.scope, c.ok)
			}
		})
	}
}
