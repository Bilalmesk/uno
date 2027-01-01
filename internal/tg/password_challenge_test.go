package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

func TestPasswordChallengeRefresh(t *testing.T) {
	expired := fmt.Errorf("wrapped: %w", tgerr.New(400, "SRP_ID_INVALID"))
	for _, tc := range []struct {
		name          string
		first, second error
		wantCalls     int
	}{
		{"valid", nil, nil, 1},
		{"spent", expired, nil, 2},
		{"spent twice", expired, expired, 2},
		{"wrong password", auth.ErrPasswordInvalid, nil, 1},
		{"changed password", tgerr.New(400, "SRP_PASSWORD_CHANGED"), nil, 1},
		{"flood", tgerr.New(420, "FLOOD_WAIT_60"), nil, 1},
		{"transport", errors.New("offline"), nil, 1},
		{"retired", expired, nil, 1},
		{"cancelled", expired, nil, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			current := true
			calls := 0
			want := &tg.AuthAuthorization{}
			got, err := checkLoginPassword(ctx, func() bool { return current }, func() (*tg.AuthAuthorization, error) {
				calls++
				if tc.name == "retired" {
					current = false
				}
				if tc.name == "cancelled" {
					cancel()
				}
				if calls == 1 && tc.first != nil {
					return nil, tc.first
				}
				return want, tc.second
			})
			success := tc.name == "valid" || tc.name == "spent"
			if calls != tc.wantCalls || (err == nil) != success || (got == want) != success {
				t.Fatalf("calls=%d err=%v", calls, err)
			}
			if tc.name == "wrong password" && err.Error() != "that password is not correct" {
				t.Fatal(err)
			}
			var wait *WaitError
			if tc.name == "flood" && !errors.As(err, &wait) {
				t.Fatal("wait discarded")
			}
		})
	}
}
