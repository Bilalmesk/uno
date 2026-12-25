package tg

import (
	"context"
	"errors"
	"net"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gotd/td/telegram/dcs"

	"uno/internal/config"
	"uno/internal/store"
)

// Run actual Start, not setState or resolverFor alone. The test resolver
// refuses every dial, even if a future regression tries the direct route.
func TestProxyRepairColdStartPreservesOfflineAdmission(t *testing.T) {
	for _, raw := range []string{"{DUMMY-invalid", "null", `{"enabled":true,"kind":"socks5","address":"bad"}`} {
		t.Run(raw, func(t *testing.T) {
			dir := t.TempDir()
			st, err := store.Open(dir + "/uno.db")
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			if err := st.PutKV(proxyKey, raw); err != nil {
				t.Fatal(err)
			}
			var dials atomic.Int32
			resolver := dcs.Plain(dcs.PlainOptions{Dial: func(context.Context, string, string) (net.Conn, error) {
				dials.Add(1)
				return nil, errors.New("synthetic dial refused")
			}})
			m := NewWithResolver(dir, config.Config{APIID: 1, APIHash: "dummy-fixture"}, st, NewHub(), resolver)
			defer m.stop(false)
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()

			m.Start()
			status := m.Status()
			if status.State != StateError || !status.ProxyRepair || status.Error != ErrProxyUnavailable.Error() ||
				!status.Configured || strings.Contains(status.Error, "DUMMY") {
				t.Fatalf("offline repair not reachable after Start: %+v", status)
			}
			m.mu.Lock()
			noClient := m.client == nil && m.cancel == nil && m.runContext != nil && m.runContext.Err() != nil
			m.mu.Unlock()
			if !noClient || dials.Load() != 0 {
				t.Fatal("unreadable proxy entered a connection")
			}
			select {
			case ev := <-events:
				got, ok := ev.Data.(Status)
				if !ok || ev.Type != "state" || !got.ProxyRepair || got.Error != status.Error || got.State != StateError {
					t.Fatalf("offline repair state event disagrees with poll: %+v", ev)
				}
			default:
				t.Fatal("missing offline repair state event")
			}
			// The explicit local repair keeps the configured API credentials;
			// do not connect using a dummy account as part of this test.
			if err := m.SetProxy(ProxySettings{Enabled: false, Kind: ProxyMTProxy}); err != nil {
				t.Fatal(err)
			}
			if got, err := m.resolverFor(); err != nil || got == nil || dials.Load() != 0 || !m.Status().Configured {
				t.Fatal("explicit repair did not restore the chosen route without a dial")
			}
		})
	}
}
