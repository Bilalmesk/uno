package tg

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
)

type logoutCleanupTasks uint8

const (
	wipeLogoutRows logoutCleanupTasks = 1 << iota
	wipeLogoutMedia
	wipeLogoutSession
	wipeLogoutAll = wipeLogoutRows | wipeLogoutMedia | wipeLogoutSession
)

type logoutCache struct {
	wipeRows    func() error
	wipeMedia   func() error
	wipeSession func() error
}

func (m *Manager) logoutCache() logoutCache {
	return logoutCache{
		wipeRows: func() error {
			// Logout has retired the identity. Finish previously admitted pin,
			// Vault and profile-count writes before deleting account rows.
			// Later commits fail their scope check.
			m.pinCommitBarrier.Lock()
			defer m.pinCommitBarrier.Unlock()
			m.vaultScanCommitBarrier.Lock()
			defer m.vaultScanCommitBarrier.Unlock()
			m.peerProfileCountCommitBarrier.Lock()
			defer m.peerProfileCountCommitBarrier.Unlock()
			return m.st.WipeAccount()
		},
		wipeSession: func() error {
			// Run has drained, but an already-leased pool caller may still be
			// inside a disk operation started before cancellation. Do not wait
			// indefinitely: leave the session task pending for a scoped retry.
			if !m.sessionIO.TryLock() {
				return errors.New("the saved sign-in is still in use")
			}
			defer m.sessionIO.Unlock()
			return removeLogoutSession(m.sessionPath, m.legacySessionPath)
		},
		wipeMedia: func() error {
			return os.RemoveAll(filepath.Join(m.dir, "media"))
		},
	}
}

// Remove only the configured session files and their exact staging siblings,
// never the app credentials or an account directory. A failed atomic replacement
// can leave the staging file behind even when the loader ignores it.
func removeLogoutSession(path, legacy string) error {
	var names []string
	for _, name := range []string{path, legacy} {
		if name != "" {
			names = append(names, name, name+".tmp")
		}
	}
	var result error
	for _, name := range names {
		info, err := os.Lstat(name)
		if err == nil {
			if info.IsDir() {
				// A session belongs in a file; never remove directories.
				err = errors.New("the saved sign-in is not a file")
			} else {
				err = os.Remove(name)
			}
		}
		if err != nil && !os.IsNotExist(err) {
			result = errors.Join(result, err)
		}
	}
	return result
}

func (c logoutCache) run(tasks logoutCleanupTasks) logoutCleanupTasks {
	if tasks&wipeLogoutSession != 0 {
		if err := c.wipeSession(); err != nil {
			log.Printf("uno: could not remove the saved sign-in on logout (%T)", err)
		} else {
			tasks &^= wipeLogoutSession
		}
	}
	if tasks&wipeLogoutRows != 0 {
		if err := c.wipeRows(); err != nil {
			log.Printf("uno: could not clear the local cache on logout (%T)", err)
		} else {
			tasks &^= wipeLogoutRows
		}
	}
	if tasks&wipeLogoutMedia != 0 {
		if err := c.wipeMedia(); err != nil {
			log.Printf("uno: could not clear cached media on logout (%T)", err)
		} else {
			tasks &^= wipeLogoutMedia
		}
	}
	return tasks
}

// errTelegramUnreachable means the core has no connection to tell. It is not a
// failure to sign out: the local sign-out still happens.
var errTelegramUnreachable = errors.New("Telegram could not be reached")

// Logout ends the session and clears the local copy of it. When Telegram cannot
// be told, which is what an offline core looks like, the local sign-out still
// happens and succeeds: a user who cannot delete their own cached chats because
// their connection is down is a worse failure than an unconfirmed logout.
// Status says plainly that Telegram was not told.
//
// An error means the account was not signed in, or Telegram answered and
// refused, in which case nothing local was cleared and the sign-out can be
// retried.
func (m *Manager) Logout(ctx context.Context) error {
	return m.logout(ctx, func(ctx context.Context) error {
		client := m.connectedClient()
		if client == nil {
			return errTelegramUnreachable
		}
		_, err := client.API().AuthLogOut(ctx)
		return err
	}, m.logoutCache())
}

func (m *Manager) logout(ctx context.Context, endSession func(context.Context) error, cache logoutCache) error {
	m.credentialsMu.Lock()
	defer m.credentialsMu.Unlock()
	m.mu.Lock()
	ready := m.state == StateReady && m.self != nil && m.self.ID != 0
	m.mu.Unlock()
	if !ready {
		return errors.New("this account is not signed in")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	confirmed := true
	if err := endSession(ctx); err != nil {
		if !errors.Is(err, errTelegramUnreachable) {
			return err
		}
		// Offline. The session on Telegram's side stays, and the user is told;
		// the copy on this machine goes regardless, because that is what they
		// asked for.
		confirmed = false
	}
	m.signOutUnconfirmed.Store(!confirmed)

	m.mu.Lock()
	m.self = nil
	m.joinReview = nil
	m.banReview = nil
	m.adminReview = nil
	m.phone = ""
	m.codeHash = ""
	m.codeBeginning = ""
	// Stop granting local access at once, even while the client drains
	// and the local database/files are being cleaned up.
	m.state, m.err = StateNeedPhone, ""
	m.logoutCleanup = wipeLogoutAll
	m.mu.Unlock()
	m.clearStories()

	m.finishLogoutCleanup(wipeLogoutAll, cache)
	m.hub.Publish(Event{Type: "reset", Data: nil})
	return nil
}

// ErrLogoutCleanupUnavailable means the current manager has no applicable
// failed sign-out cleanup, or a client/new login has started.
var ErrLogoutCleanupUnavailable = errors.New("local sign-out cleanup is not available in this account view")

// RetryLogoutCleanup retries only the failed local work, never Telegram logout.
func (m *Manager) RetryLogoutCleanup(ctx context.Context) error {
	return m.retryLogoutCleanup(ctx, m.logoutCache())
}

func (m *Manager) retryLogoutCleanup(ctx context.Context, cache logoutCache) error {
	m.credentialsMu.Lock()
	defer m.credentialsMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	tasks := m.logoutCleanup
	// A previous bounded stop may still be draining the same cancelled run.
	// Never let an old cleanup stop, or delete a session for, a new login.
	draining := m.runContext != nil && m.runContext.Err() != nil
	eligible := tasks != 0 && m.state == StateNeedPhone && m.self == nil &&
		((m.client == nil && m.cancel == nil) || draining)
	m.mu.Unlock()
	if !eligible {
		return ErrLogoutCleanupUnavailable
	}
	m.finishLogoutCleanup(tasks, cache)
	return nil
}

func (m *Manager) finishLogoutCleanup(tasks logoutCleanupTasks, cache logoutCache) {
	// gotd can still write its session while stopping. If it has not finished,
	// delete nothing yet and keep the work available for an explicit retry.
	if m.stop(false) {
		tasks = cache.run(tasks)
	}
	m.setLogoutCleanup(tasks)
}

func (m *Manager) setLogoutCleanup(tasks logoutCleanupTasks) {
	m.mu.Lock()
	m.logoutCleanup = tasks
	m.mu.Unlock()
	m.setState(StateNeedPhone, "")
}
