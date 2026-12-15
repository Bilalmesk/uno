package tg

import (
	"context"
	"testing"
)

// Local premium changes what Uno draws and nothing else. These tests pin the
// "nothing else": it works with no client, so it cannot have sent anything.
func TestLocalPremiumIsOffByDefaultAndNeedsNoConnection(t *testing.T) {
	m := ghostManager(t) // a manager with a store and no Telegram client
	if got := m.Premium(); got.Enabled {
		t.Fatalf("a fresh account has local premium on: %+v", got)
	}
	if err := m.SetPremium(context.Background(), PremiumSettings{Enabled: true}); err != nil {
		t.Fatalf("SetPremium with no connection = %v, want nil: the setting must never touch the network", err)
	}
	if got := m.Premium(); !got.Enabled {
		t.Fatalf("read back %+v, want it on", got)
	}
	// The upload cap is a constant and the setting must not move it: a free
	// account's larger upload still fails on the server, whatever Uno draws.
	if maxUploadBytes != 64<<20 {
		t.Fatalf("maxUploadBytes = %d, want the free-account cap untouched", maxUploadBytes)
	}
}
