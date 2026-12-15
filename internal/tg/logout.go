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
)

type logoutCache struct {
	wipeRows  func() error
	wipeMedia func() error
}

func (m *Manager) logoutCache() logoutCache {
	return logoutCache{
		wipeRows: m.st.WipeAccount,
		wipeMedia: func() error {
			return os.RemoveAll(filepath.Join(m.dir, "media"))
		},
	}
}

func (c logoutCache) run(tasks logoutCleanupTasks) logoutCleanupTasks {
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

// Logout ends the Telegram session and attempts the usual local cache cleanup.
// An error means Telegram sign-out was not confirmed and no cleanup was begun.
// After confirmed sign-out, Status reports any incomplete local cleanup.
func (m *Manager) Logout(ctx context.Context) error {
	return m.logout(ctx, func(ctx context.Context) error {
		client := m.connectedClient()
		if client == nil {
			return errors.New("Telegram is not connected")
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
	if err := endSession(ctx); err != nil {
		return err
	}

	m.mu.Lock()
	m.self = nil
	m.phone = ""
	m.codeHash = ""
	// Stop granting access to cached chats as soon as Telegram confirmed
	// sign-out, even while the local database/files are being cleaned up.
	m.state, m.err = StateNeedPhone, ""
	m.mu.Unlock()
	m.Stop()

	m.setLogoutCleanup(cache.run(wipeLogoutRows | wipeLogoutMedia))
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
	eligible := tasks != 0 && m.state == StateNeedPhone && m.self == nil && m.client == nil && m.cancel == nil
	m.mu.Unlock()
	if !eligible {
		return ErrLogoutCleanupUnavailable
	}
	m.setLogoutCleanup(cache.run(tasks))
	return nil
}

func (m *Manager) setLogoutCleanup(tasks logoutCleanupTasks) {
	m.mu.Lock()
	m.logoutCleanup = tasks
	m.mu.Unlock()
	m.setState(StateNeedPhone, "")
}
