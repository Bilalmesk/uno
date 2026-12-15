package tg

import (
	"context"
	"errors"
	"testing"
)

func TestLogoutCleanupRetriesOnlyFailedLocalWork(t *testing.T) {
	for _, failed := range []struct {
		name string
		task logoutCleanupTasks
	}{{"database", wipeLogoutRows}, {"media", wipeLogoutMedia}} {
		t.Run(failed.name, func(t *testing.T) {
			m := &Manager{hub: NewHub(), state: StateReady, self: &Self{ID: 42}, phone: "fixture", codeHash: "fixture"}
			events, closeEvents := m.hub.Subscribe()
			defer closeEvents()
			remoteCalls, rows, files := 0, 0, 0
			stopErr := errors.New("synthetic failure")
			var revokeFails = true
			revoke := func(context.Context) error {
				remoteCalls++
				if revokeFails {
					return stopErr
				}
				return nil
			}
			cache := logoutCache{
				wipeRows: func() error {
					if m.Status().State != StateNeedPhone {
						t.Fatal("chat cache stayed available after confirmed remote logout")
					}
					rows++
					if failed.task == wipeLogoutRows && rows < 3 {
						return stopErr
					}
					return nil
				},
				wipeMedia: func() error {
					files++
					if failed.task == wipeLogoutMedia && files < 3 {
						return stopErr
					}
					return nil
				},
			}
			if err := m.logout(t.Context(), revoke, cache); !errors.Is(err, stopErr) {
				t.Fatalf("expected remote failure, got %v", err)
			}
			if s := m.Status(); s.State != StateReady || s.Self == nil || s.LogoutCleanupPending || rows+files != 0 {
				t.Fatalf("remote refusal changed the profile or its local data: %+v", s)
			}

			revokeFails = false
			if err := m.logout(t.Context(), revoke, cache); err != nil {
				t.Fatal(err)
			}
			if s := m.Status(); s.State != StateNeedPhone || s.Self != nil || s.Phone != "" || !s.LogoutCleanupPending {
				t.Fatalf("partial local cleanup did not report a signed-out profile: %+v", s)
			}
			select {
			case ev := <-events:
				status, ok := ev.Data.(Status)
				if ev.Type != "state" || !ok || !status.LogoutCleanupPending || status.State != StateNeedPhone {
					t.Fatalf("partial cleanup was lost in the signed-out event: %+v", ev)
				}
			default:
				t.Fatal("no status event followed sign-out")
			}

			cancelled, cancel := context.WithCancel(t.Context())
			cancel()
			if err := m.retryLogoutCleanup(cancelled, cache); !errors.Is(err, context.Canceled) {
				t.Fatalf("a canceled retry was accepted: %v", err)
			}
			for i := range 2 {
				if err := m.retryLogoutCleanup(t.Context(), cache); err != nil {
					t.Fatal(err)
				}
				if pending := m.Status().LogoutCleanupPending; pending != (i == 0) {
					t.Fatalf("unexpected pending cleanup after retry %d: %t", i+1, pending)
				}
			}
			if remoteCalls != 2 || (failed.task == wipeLogoutRows && (rows != 3 || files != 1)) ||
				(failed.task == wipeLogoutMedia && (rows != 1 || files != 3)) {
				t.Fatalf("retry hit Telegram or already cleared data: calls=%d rows=%d media=%d", remoteCalls, rows, files)
			}
			if err := m.retryLogoutCleanup(t.Context(), cache); !errors.Is(err, ErrLogoutCleanupUnavailable) {
				t.Fatalf("completed cleanup could be repeated: %v", err)
			}
		})
	}
}

func TestLogoutCleanupCannotCarryIntoAnotherLogin(t *testing.T) {
	unexpected := func() error { t.Fatal("an ineligible retry attempted local deletion"); return nil }
	cache := logoutCache{wipeRows: unexpected, wipeMedia: unexpected}
	m := &Manager{hub: NewHub(), state: StateNeedPhone, logoutCleanup: wipeLogoutRows}
	m.setState(StateConnecting, "")
	m.setState(StateNeedPhone, "")
	if m.Status().LogoutCleanupPending {
		t.Fatal("starting a new login left the old retry exposed")
	}
	if err := m.retryLogoutCleanup(t.Context(), cache); !errors.Is(err, ErrLogoutCleanupUnavailable) {
		t.Fatalf("old cleanup could delete newer data: %v", err)
	}
	other := &Manager{hub: NewHub(), state: StateNeedPhone}
	if err := other.retryLogoutCleanup(t.Context(), cache); !errors.Is(err, ErrLogoutCleanupUnavailable) {
		t.Fatalf("a separate signed-out profile inherited cleanup authority: %v", err)
	}
}
