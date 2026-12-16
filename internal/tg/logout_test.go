package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gotd/td/session"
	"uno/internal/config"
	"uno/internal/secret"
	"uno/internal/store"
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
				wipeSession: func() error { return nil },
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
	cache := logoutCache{wipeRows: unexpected, wipeMedia: unexpected, wipeSession: unexpected}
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
		wipeSession: func() error { return nil },
		wipeRows:    func() error { rows++; return nil },
		wipeMedia:   func() error { files++; return nil },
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
		wipeSession: func() error { return nil },
		wipeRows:    func() error { rows++; return nil },
		wipeMedia:   func() error { files++; return nil },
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

func TestOfflineLogoutRemovesOnlyOwnedSessionAndLegacyFallback(t *testing.T) {
	for _, secondary := range []bool{false, true} {
		name := "primary"
		if secondary {
			name = "secondary"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			st, err := store.Open(filepath.Join(dir, "uno.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			m := New(dir, config.Config{}, st, NewHub())
			primary, legacy := m.sessionPath, m.legacySessionPath
			sessionDir := filepath.Join(dir, "account-sessions")
			if err := os.Mkdir(sessionDir, 0o700); err != nil {
				t.Fatal(err)
			}
			secondaryPath := filepath.Join(sessionDir, "fixture.bin")
			path, fallback := primary, legacy
			preserved := []string{secondaryPath}
			if secondary {
				path, fallback = secondaryPath, ""
				preserved = []string{primary, legacy}
			}
			m.SetAccountStorage(path, fallback, nil)
			m.state, m.self = StateReady, &Self{ID: 42}

			before := secret.NewSessionStorage(path, fallback)
			if err := before.StoreSession(t.Context(), []byte("synthetic session")); err != nil {
				t.Fatal(err)
			}
			if fallback != "" {
				if err := os.WriteFile(fallback, []byte("synthetic legacy session"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			ownedStaging := []string{path + ".tmp"}
			if fallback != "" {
				ownedStaging = append(ownedStaging, fallback+".tmp")
			}
			for _, name := range ownedStaging {
				if err := secret.NewSessionStorage(name, "").StoreSession(t.Context(), []byte("synthetic staged session")); err != nil {
					t.Fatal(err)
				}
			}
			for _, name := range append([]string(nil), preserved...) {
				preserved = append(preserved, name+".tmp")
			}
			preserved = append(preserved, filepath.Join(dir, "app-credentials.fixture"), filepath.Join(dir, "saved-export.fixture"))
			for _, name := range preserved {
				if err := os.WriteFile(name, []byte("keep"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if existing, err := before.LoadSession(t.Context()); err != nil || string(existing) != "synthetic session" {
				t.Fatalf("test precondition: saved sign-in unreadable: %v", err)
			}
			if err := m.Logout(t.Context()); err != nil {
				t.Fatal(err)
			}
			if s := m.Status(); s.State != StateNeedPhone || s.LogoutCleanupPending || s.LogoutSessionCleanupPending || !s.SignOutUnconfirmed {
				t.Fatalf("successful offline sign-out was not reported correctly: %+v", s)
			}
			// A fresh manager uses the same loader as production Start on restart.
			restarted := New(dir, config.Config{}, st, NewHub())
			restarted.SetAccountStorage(path, fallback, nil)
			after := secret.NewSessionStorage(restarted.sessionPath, restarted.legacySessionPath)
			if _, err := after.LoadSession(t.Context()); !errors.Is(err, session.ErrNotFound) {
				t.Fatalf("a fresh manager could still load a local sign-in: %v", err)
			}
			for _, name := range ownedStaging {
				if _, err := os.Lstat(name); !os.IsNotExist(err) {
					t.Fatalf("owned session staging file survived successful sign-out: %s: %v", filepath.Base(name), err)
				}
			}
			for _, name := range preserved {
				if b, err := os.ReadFile(name); err != nil || string(b) != "keep" {
					t.Fatalf("unrelated local data was changed: %s: %v", filepath.Base(name), err)
				}
			}
		})
	}
}

func TestSessionStagingCleanupIsRetriableWithoutRemovingDirectories(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, NewHub())
	m.state, m.self = StateReady, &Self{ID: 42}
	stagingDir := m.sessionPath + ".tmp"
	if err := os.Mkdir(stagingDir, 0o700); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(stagingDir, "keep")
	if err := os.WriteFile(keep, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	otherStaging := m.legacySessionPath + ".tmp"
	if err := os.WriteFile(otherStaging, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := m.Logout(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := m.Status(); !status.LogoutSessionCleanupPending || !status.SignOutUnconfirmed {
		t.Fatalf("blocked staging cleanup was reported as done: %+v", status)
	}
	if _, err := os.Lstat(otherStaging); !os.IsNotExist(err) {
		t.Fatalf("another owned staging file was not attempted: %v", err)
	}
	if data, err := os.ReadFile(keep); err != nil || string(data) != "keep" {
		t.Fatalf("cleanup touched unrelated contents: %v", err)
	}
	if err := m.RetryLogoutCleanup(t.Context()); err != nil || !m.Status().LogoutSessionCleanupPending {
		t.Fatalf("directory was ignored or removed on retry: %v", err)
	}
	if err := os.Remove(keep); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(stagingDir); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stagingDir, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.RetryLogoutCleanup(t.Context()); err != nil || m.Status().LogoutSessionCleanupPending {
		t.Fatalf("scoped retry could not clear staging file: %v", err)
	}
	if _, err := os.Lstat(stagingDir); !os.IsNotExist(err) {
		t.Fatalf("staging file survived retry: %v", err)
	}
}

func TestRemoveSessionStagingLinkDoesNotTouchItsTarget(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "session.bin")
	target := filepath.Join(dir, "unrelated.fixture")
	if err := os.WriteFile(target, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path+".tmp"); err != nil {
		t.Skipf("symbolic link unavailable: %v", err)
	}
	if err := removeLogoutSession(path, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(path + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("staging link was not removed: %v", err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "keep" {
		t.Fatalf("cleanup followed the link: %v", err)
	}
}

func TestSessionCleanupFailureIsRetriableWithoutTelegram(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, NewHub())
	m.state, m.self = StateReady, &Self{ID: 42}
	// A nonempty directory makes removal fail without permissions or
	// platform-specific locks; removal must not recurse into it.
	if err := os.Mkdir(m.sessionPath, 0o700); err != nil {
		t.Fatal(err)
	}
	blocker := filepath.Join(m.sessionPath, "do-not-recurse")
	if err := os.WriteFile(blocker, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.legacySessionPath, []byte("synthetic fallback"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.Logout(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s := m.Status(); s.State != StateNeedPhone || !s.LogoutCleanupPending || !s.LogoutSessionCleanupPending || !s.SignOutUnconfirmed {
		t.Fatalf("saved sign-in cleanup failure was not reported: %+v", s)
	}
	if _, err := os.Stat(m.legacySessionPath); !os.IsNotExist(err) {
		t.Fatalf("legacy file was not attempted after the first failure: %v", err)
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatalf("cleanup touched a file it must preserve: %v", err)
	}
	if err := m.RetryLogoutCleanup(t.Context()); err != nil || !m.Status().LogoutSessionCleanupPending {
		t.Fatalf("cleanup removed a directory instead of a session file: %v", err)
	}
	if err := os.Remove(m.sessionPath); err != nil {
		t.Fatal(err)
	}
	if err := m.RetryLogoutCleanup(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s := m.Status(); s.State != StateNeedPhone || s.LogoutCleanupPending || s.LogoutSessionCleanupPending {
		t.Fatalf("retry did not clear only the pending session work: %+v", s)
	}
}

func TestLogoutDrainsSessionWriterBeforeRemoval(t *testing.T) {
	m := &Manager{hub: NewHub(), state: StateReady, self: &Self{ID: 42}, sessionPath: filepath.Join(t.TempDir(), "session.bin")}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	m.runContext, m.cancel, m.runDone = ctx, cancel, make(chan struct{})
	done := m.runDone
	writeErr := make(chan error, 1)
	go func() {
		defer close(done)
		<-ctx.Done()
		// Model a last write by the retiring gotd run before it exits.
		writeErr <- secret.NewSessionStorage(m.sessionPath, "").StoreSession(t.Context(), []byte("final synthetic write"))
		m.setState(StateReady, "")
	}()
	cache := logoutCache{
		wipeRows: func() error { return nil }, wipeMedia: func() error { return nil },
		wipeSession: func() error { return removeLogoutSession(m.sessionPath, "") },
	}
	if err := m.logout(t.Context(), func(context.Context) error { return errTelegramUnreachable }, cache); err != nil {
		t.Fatal(err)
	}
	if err := <-writeErr; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(m.sessionPath); !os.IsNotExist(err) || m.Status().State != StateNeedPhone {
		t.Fatalf("retiring client restored session or login state: %v", err)
	}
}

func TestLogoutDrainTimeoutKeepsFilesAndAllowsScopedRetry(t *testing.T) {
	m := &Manager{
		hub: NewHub(), state: StateReady, self: &Self{ID: 42},
		sessionPath: filepath.Join(t.TempDir(), "session.bin"),
	}
	storage := secret.NewSessionStorage(m.sessionPath, "")
	if err := storage.StoreSession(t.Context(), []byte("synthetic session")); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	m.runContext, m.cancel, m.runDone = ctx, cancel, make(chan struct{})
	done := m.runDone
	rows, media := 0, 0
	cache := logoutCache{
		wipeRows: func() error { rows++; return nil }, wipeMedia: func() error { media++; return nil },
		wipeSession: func() error { return removeLogoutSession(m.sessionPath, "") },
	}
	// Let the bounded stop expire, modeling a cancelled run still draining.
	if err := m.logout(t.Context(), func(context.Context) error { return errTelegramUnreachable }, cache); err != nil {
		t.Fatal(err)
	}
	if rows+media != 0 || ctx.Err() == nil || !m.Status().LogoutSessionCleanupPending {
		t.Fatal("a draining run permitted local deletion or lost its retry")
	}
	if _, err := storage.LoadSession(t.Context()); err != nil {
		t.Fatalf("session was removed before the writer stopped: %v", err)
	}
	m.Start()
	if m.runDone != done || m.Status().State != StateNeedPhone {
		t.Fatal("same manager restarted while saved sign-in cleanup was pending")
	}
	close(done)
	if err := m.retryLogoutCleanup(t.Context(), cache); err != nil {
		t.Fatal(err)
	}
	if _, err := storage.LoadSession(t.Context()); !errors.Is(err, session.ErrNotFound) ||
		m.Status().LogoutCleanupPending || rows != 1 || media != 1 {
		t.Fatalf("scoped retry did not finish after the run stopped: %v", err)
	}
}

func TestRetiredSessionStorageCannotRecreateSavedSignIn(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, NewHub())
	m.state, m.self = StateReady, &Self{ID: 42}
	run, stop := context.WithCancel(t.Context())
	defer stop()
	m.runContext, m.cancel, m.runDone = run, stop, make(chan struct{})
	close(m.runDone) // The gotd Run has already finished.
	retiring := m.sessionStorage(run)

	// Ordinary migration while a run is active still works.
	if err := os.WriteFile(m.legacySessionPath, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	if value, err := retiring.LoadSession(t.Context()); err != nil || string(value) != "fixture" {
		t.Fatalf("normal session migration failed: %v", err)
	}
	if _, err := os.Stat(m.legacySessionPath); !os.IsNotExist(err) {
		t.Fatalf("ordinary migration kept its legacy file: %v", err)
	}

	// An externally leased caller inside storage must not race deletion.
	m.sessionIO.Lock()
	err = m.Logout(t.Context())
	m.sessionIO.Unlock()
	if err != nil || !m.Status().LogoutSessionCleanupPending {
		t.Fatalf("in-flight caller did not leave cleanup pending: %v", err)
	}
	if _, err := os.Stat(m.sessionPath); err != nil {
		t.Fatalf("cleanup removed the key before the older disk operation finished: %v", err)
	}
	if err := m.RetryLogoutCleanup(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := retiring.StoreSession(t.Context(), []byte("never recreate")); !errors.Is(err, context.Canceled) {
		t.Fatalf("a retired writer was allowed through: %v", err)
	}
	if _, err := retiring.LoadSession(t.Context()); !errors.Is(err, context.Canceled) {
		t.Fatalf("a retired reader could migrate a key: %v", err)
	}
	if _, err := os.Stat(m.sessionPath); !os.IsNotExist(err) {
		t.Fatalf("retired caller recreated the saved sign-in: %v", err)
	}

	active := m.sessionStorage(t.Context())
	if err := active.StoreSession(t.Context(), []byte("fresh fixture")); err != nil {
		t.Fatalf("fresh sign-in could not save new data: %v", err)
	}
	if value, err := active.LoadSession(t.Context()); err != nil || string(value) != "fresh fixture" {
		t.Fatalf("fresh sign-in could not read its data: %v", err)
	}
}
