package tg

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tgerr"
	"uno/internal/download"
	"uno/internal/store"
)

func TestQueueThrottleBelongsToLogin(t *testing.T) {
	for _, action := range []string{"logout", "pause", "remove"} {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			st := openIntegrityStore(t, dir)
			m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
			dl := queuedIntegrityJob(t, st, dir, 42)
			q := &Queue{m: m}
			q.runDownload(t.Context(), dl, func(ctx context.Context, claim store.Download, progress func(int64, int64)) (vaultDownloadResult, error) {
				var err error
				switch action {
				case "logout":
					err = m.Logout(ctx)
					if m.Status().LogoutCleanupPending {
						t.Fatal("incomplete logout")
					}
					m.mu.Lock()
					m.self = &Self{ID: 43}
					m.state = StateReady
					m.mu.Unlock()
				case "pause":
					err = st.PauseDownload(claim.ID)
				case "remove":
					err = st.DeleteDownload(claim.ID)
				}
				if err != nil {
					t.Fatal(err)
				}
				progress(1, 42)
				return vaultDownloadResult{}, tgerr.New(420, "FLOOD_WAIT_60")
			})
			until, _ := m.gate.Until()
			_, persisted := st.GetKV(floodKey)
			want := action != "logout"
			if until.After(time.Now()) != want || persisted != want {
				t.Fatalf("gate %v, persisted %v, want pause %v", until, persisted, want)
			}
		})
	}
}

func TestVaultLateChunkAfterSignOutKeepsVerifiedPrefix(t *testing.T) {
	for _, retry := range []bool{false, true} {
		name := "logout"
		if retry {
			name = "cleanup retry"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			st := openIntegrityStore(t, dir)
			m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
			data := bytes.Repeat([]byte{37}, download.PartSize+17)
			dl := queuedIntegrityJob(t, st, dir, len(data))
			prefix := data[:download.PartSize]
			digest := sha256.Sum256(prefix)
			if err := os.WriteFile(dl.Path, prefix, 0600); err != nil {
				t.Fatal(err)
			}
			if err := st.SaveDownloadCheckpoint(dl, store.DownloadCheckpoint{DocumentID: 7, Size: int64(len(data)), PartSize: download.PartSize, Prefix: download.PartSize, Digest: digest[:]}); err != nil {
				t.Fatal(err)
			}
			dl.Offset = download.PartSize
			entered := make(chan struct{}, 1)
			release := make(chan struct{})
			defer func() {
				select {
				case <-release:
				default:
					close(release)
				}
			}()
			source := &integrityMemorySource{memoryFile: memoryFile{data: data}, filter: func(ctx context.Context, off int64) error {
				select {
				case entered <- struct{}{}:
				default:
				}
				<-release
				return nil
			}}
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()
			done := make(chan struct{})
			go func() {
				defer close(done)
				q := &Queue{m: m}
				q.runDownload(t.Context(), dl, func(ctx context.Context, d store.Download, emit func(int64, int64)) (vaultDownloadResult, error) {
					return downloadIntegrityFixture(m, ctx, d, emit, source.builder)
				})
			}()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("chunk never requested")
			}
			if retry {
				cache := m.logoutCache()
				wipe := cache.wipeRows
				cache.wipeRows = func() error { return errors.New("synthetic failure") }
				if err := m.logout(t.Context(), func(context.Context) error { return errTelegramUnreachable }, cache); err != nil {
					t.Fatal(err)
				}
				if !m.Status().LogoutCleanupPending {
					t.Fatal("expected pending cleanup")
				}
				cache.wipeRows = wipe
				if err := m.retryLogoutCleanup(t.Context(), cache); err != nil {
					t.Fatal(err)
				}
			} else if err := m.Logout(t.Context()); err != nil {
				t.Fatal(err)
			}
			if m.Status().LogoutCleanupPending {
				t.Fatal("incomplete cleanup")
			}
			m.mu.Lock()
			m.self = &Self{ID: 43}
			m.state = StateReady
			m.mu.Unlock()
			close(release)
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("worker stuck")
			}
			if got, err := os.ReadFile(dl.Path); err != nil || !bytes.Equal(got, prefix) {
				t.Fatalf("original prefix changed, size %d: %v", len(got), err)
			}
			if _, err := os.Stat(strings.TrimSuffix(dl.Path, ".part")); !os.IsNotExist(err) {
				t.Fatal("published after retirement")
			}
			if _, found, err := st.GetDownload(dl.ID); err != nil || found {
				t.Fatalf("old row returned: %v %v", found, err)
			}
			for {
				select {
				case event := <-events:
					if event.Type == "download" {
						t.Fatal("published late progress")
					}
				default:
					return
				}
			}
		})
	}
}
