package tg

import (
	"context"
	"errors"
	"testing"
	"time"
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

// Signing out with no connection must still clear the local copy. Refusing
// because Telegram cannot be reached leaves a user's cached chats on disk when
// they asked for them to be gone, which is the worse failure of the two.
func TestOfflineSignOutStillClearsTheLocalCopy(t *testing.T) {
	m := &Manager{hub: NewHub(), state: StateReady, self: &Self{ID: 42}, phone: "fixture", codeHash: "fixture"}
	events, closeEvents := m.hub.Subscribe()
	defer closeEvents()
	rows, files := 0, 0
	cache := logoutCache{
		wipeRows:  func() error { rows++; return nil },
		wipeMedia: func() error { files++; return nil },
	}
	// What Logout does when the core has no client: it cannot tell Telegram.
	if err := m.logout(t.Context(), func(context.Context) error { return errTelegramUnreachable }, cache); err != nil {
		t.Fatalf("an offline sign-out failed instead of clearing locally: %v", err)
	}
	s := m.Status()
	if s.State != StateNeedPhone || s.Self != nil || s.Phone != "" || m.codeHash != "" {
		t.Fatalf("the account was not signed out locally: %+v", s)
	}
	if rows != 1 || files != 1 {
		t.Fatalf("the local copy was not cleared: rows=%d files=%d", rows, files)
	}
	if !s.SignOutUnconfirmed {
		t.Fatal("the status does not say that Telegram was never told")
	}
	if s.LogoutCleanupPending {
		t.Fatal("an offline sign-out left a cleanup retry pending when the cleanup succeeded")
	}
	// The state change is published too, so the reset is looked for rather than
	// assumed to be the first thing on the wire.
	deadline := time.After(2 * time.Second)
	for {
		select {
		case ev := <-events:
			if ev.Type == "reset" {
				return
			}
		case <-deadline:
			t.Fatal("the window was never told the account was signed out")
		}
	}
}

// A refusal Telegram actually answered is different: nothing local is touched,
// and the sign-out can be tried again.
func TestAnAnsweredRefusalStillLeavesEverythingInPlace(t *testing.T) {
	m := &Manager{hub: NewHub(), state: StateReady, self: &Self{ID: 42}, phone: "fixture", codeHash: "fixture"}
	rows, files := 0, 0
	cache := logoutCache{
		wipeRows:  func() error { rows++; return nil },
		wipeMedia: func() error { files++; return nil },
	}
	refusal := errors.New("AUTH_TOKEN_EXPIRED")
	if err := m.logout(t.Context(), func(context.Context) error { return refusal }, cache); !errors.Is(err, refusal) {
		t.Fatalf("expected the refusal, got %v", err)
	}
	s := m.Status()
	if s.State != StateReady || s.Self == nil || rows+files != 0 {
		t.Fatalf("a refusal changed the local profile: %+v", s)
	}
	if s.SignOutUnconfirmed {
		t.Fatal("a refusal was reported as an unconfirmed sign-out")
	}
}
