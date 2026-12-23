package tg

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
	"uno/internal/store"
)

func TestVaultScanCannotRecreateRowsAfterLocalSignOut(t *testing.T) {
	for _, tc := range []struct {
		name    string
		rows    []tg.MessageClass
		err     error
		relogin bool
		retry   bool
	}{
		{"late page", []tg.MessageClass{videoMessage(1, "Late Fixture S01E01")}, nil, false, false},
		{"late empty completion", nil, nil, false, false},
		{"late flood", nil, tgerr.New(420, "FLOOD_WAIT_60"), false, false},
		{"replacement login", []tg.MessageClass{videoMessage(1, "Late Fixture S01E01")}, nil, true, false},
		{"cleanup retry", []tg.MessageClass{videoMessage(1, "Late Fixture S01E01")}, nil, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			st, err := store.Open(dir + "/uno.db")
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			const peer = "chat:9"
			if err := st.PutVaultItem(store.VaultItem{PeerKey: peer, MsgID: 4, SeriesKey: "seed", Title: "Seed", Episode: 1, FileID: 9004, Size: 1024, Quality: "1080p"}); err != nil {
				t.Fatal(err)
			}
			m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
			entered, release := make(chan struct{}), make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			defer unblock()
			done := make(chan error, 1)
			progress := make(chan int, 2)
			go func() {
				_, e := m.scanChannel(t.Context(), peer, func(string) (vaultHistoryFetch, error) {
					return func(context.Context, int, int) ([]tg.MessageClass, error) {
						close(entered)
						<-release
						return tc.rows, tc.err
					}, nil
				}, func(scanned int) { progress <- scanned })
				done <- e
			}()
			select {
			case <-entered:
			case <-time.After(2 * time.Second):
				t.Fatal("did not reach synthetic history")
			}
			if tc.retry {
				cache := m.logoutCache()
				realWipe := cache.wipeRows
				cache.wipeRows = func() error { return errors.New("synthetic wipe failure") }
				if err := m.logout(t.Context(), func(context.Context) error { return errTelegramUnreachable }, cache); err != nil {
					t.Fatal(err)
				}
				if !m.Status().LogoutCleanupPending {
					t.Fatal("failed wipe not pending")
				}
				cache.wipeRows = realWipe
				if err := m.retryLogoutCleanup(t.Context(), cache); err != nil {
					t.Fatal(err)
				}
			} else if err := m.Logout(t.Context()); err != nil {
				t.Fatal(err)
			}
			if m.Status().LogoutCleanupPending {
				t.Fatal("fixture expected completed local cleanup")
			}
			rows, err := st.VaultItems(peer)
			if err != nil || len(rows) != 0 {
				t.Fatalf("wipe itself did not clear: rows=%d err=%v", len(rows), err)
			}
			if tc.relogin {
				m.mu.Lock()
				m.self = &Self{ID: 43}
				m.state = StateReady
				m.mu.Unlock()
				if err := st.PutVaultItem(store.VaultItem{PeerKey: "chat:10", MsgID: 9, SeriesKey: "new", Title: "New", FileID: 9999, Size: 1024, Quality: "1080p"}); err != nil {
					t.Fatal(err)
				}
			} else {
				_, e := m.scanChannel(t.Context(), peer, func(string) (vaultHistoryFetch, error) { t.Error("retired account prepared history"); return nil, nil }, nil)
				if !errors.Is(e, ErrVaultScanRetired) {
					t.Fatalf("new signed-out scan: %v", e)
				}
			}
			unblock()
			var scanErr error
			select {
			case scanErr = <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("scan did not return")
			}
			rows, err = st.VaultItems(peer)
			state, stateErr := st.ScanStateOf(peer)
			_, cursor := st.GetKV(scanCursorKey(peer))
			_, flood := st.GetKV(floodKey)
			if err != nil || stateErr != nil || len(rows) != 0 || state.WatermarkID != 0 || cursor || flood || !errors.Is(scanErr, ErrVaultScanRetired) || len(progress) != 0 {
				t.Fatalf("retired scan: err=%v rows=%d watermark=%d cursor=%t flood=%t progress=%d storeErrors=%v/%v", scanErr, len(rows), state.WatermarkID, cursor, flood, len(progress), err, stateErr)
			}
			if tc.relogin {
				replacement, err := st.VaultItems("chat:10")
				if err != nil || len(replacement) != 1 || replacement[0].FileID != 9999 {
					t.Fatalf("replacement changed: %+v %v", replacement, err)
				}
			}
		})
	}
}

func TestVaultLogoutDrainsAdmittedCommitBeforeWipe(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
	scope := m.vaultScope()
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	commitDone := make(chan error, 1)
	go func() {
		commitDone <- m.vaultScanCommit(scope, func() error {
			close(entered)
			<-release
			return st.PutVaultItem(store.VaultItem{PeerKey: "chat:9", MsgID: 1, SeriesKey: "test", Title: "Test", FileID: 9001, Size: 1, Quality: "1080p"})
		})
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("commit never admitted")
	}
	logoutDone := make(chan error, 1)
	go func() { logoutDone <- m.Logout(t.Context()) }()
	deadline := time.Now().Add(2 * time.Second)
	for m.Status().State != StateNeedPhone && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if m.Status().State != StateNeedPhone {
		t.Fatal("logout did not retire identity")
	}
	select {
	case e := <-logoutDone:
		t.Fatalf("wipe returned while old commit admitted: %v", e)
	default:
	}
	unblock()
	select {
	case e := <-commitDone:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("commit did not finish")
	}
	select {
	case e := <-logoutDone:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("logout did not finish")
	}
	rows, err := st.VaultItems("chat:9")
	if err != nil || len(rows) != 0 || m.Status().LogoutCleanupPending {
		t.Fatalf("old rows survived: %d %v", len(rows), err)
	}
	if e := m.vaultScanCommit(scope, func() error { t.Error("retired commit entered store"); return nil }); !errors.Is(e, ErrVaultScanRetired) {
		t.Fatalf("retired commit: %v", e)
	}
}
