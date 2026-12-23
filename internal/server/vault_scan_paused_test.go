package server

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"uno/internal/tg"
)

// A scan that stopped is only a pause when the work up to that point is durable
// and the person is still there to be told. Getting this wrong turns an
// unresumable scan into a 200 that claims it can be resumed, which is a worse
// answer than the error it replaced: the reader presses Resume and starts from
// the top with nothing to continue from.
func TestVaultScanPausedOnlyForADeadlineWithACheckpoint(t *testing.T) {
	expired := func() context.Context {
		// A deadline that has already passed, without calling cancel: cancel
		// would make it Canceled and test the wrong branch.
		ctx, _ := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		return ctx
	}
	cancelled := func() context.Context {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		return ctx
	}
	for _, tc := range []struct {
		name       string
		checkpoint bool
		caller     context.Context
		scan       context.Context
		err        error
		want       bool
	}{
		{
			name:       "no checkpoint is a failure, however the scan stopped",
			checkpoint: false,
			caller:     context.Background(),
			scan:       context.Background(),
			err:        context.DeadlineExceeded,
			want:       false,
		},
		{
			name:       "a caller who left gets no answer at all",
			checkpoint: true,
			caller:     cancelled(),
			scan:       context.Background(),
			err:        context.DeadlineExceeded,
			want:       false,
		},
		{
			name:       "a real error is a failure, not a pause",
			checkpoint: true,
			caller:     context.Background(),
			scan:       context.Background(),
			err:        errors.New("Telegram did not return an older Vault history page; try again"),
			want:       false,
		},
		{
			name:       "the local deadline with a durable checkpoint is a pause",
			checkpoint: true,
			caller:     context.Background(),
			scan:       expired(),
			err:        context.DeadlineExceeded,
			want:       true,
		},
		{
			name:       "an upstream deadline before the local budget expires is a failure",
			checkpoint: true,
			caller:     context.Background(),
			scan:       context.Background(),
			err:        context.DeadlineExceeded,
			want:       false,
		},
		{
			name:       "a real store error coinciding with the local deadline remains a failure",
			checkpoint: true,
			caller:     context.Background(),
			scan:       expired(),
			err:        errors.New("write checkpoint: SQLite I/O error"),
			want:       false,
		},
		{
			name:       "a retired account cannot be paused even if its deadline expired",
			checkpoint: true,
			caller:     context.Background(),
			scan:       expired(),
			err:        tg.ErrVaultScanRetired,
			want:       false,
		},
		{
			name:       "the own expired deadline with a flattened canonical deadline error is a pause",
			checkpoint: true,
			caller:     context.Background(),
			scan:       expired(),
			err:        errors.New("context deadline exceeded"),
			want:       true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", "/api/vault/scan", nil).WithContext(tc.caller)
			if got := vaultScanPaused(r, tc.scan, tc.err, tc.checkpoint); got != tc.want {
				t.Fatalf("paused = %t, want %t", got, tc.want)
			}
		})
	}
}
