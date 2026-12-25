package tg

import (
	"bytes"
	"context"
	"crypto/sha256"
	"os"
	"testing"
	"time"

	"uno/internal/download"
	"uno/internal/store"
)

// downloadRow reads one row back without its generation, which Downloads does
// not select. The generation comes from the claim itself.
func downloadRow(t *testing.T, st *store.Store, id int64) store.Download {
	t.Helper()
	rows, err := st.Downloads()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.ID == id {
			return row
		}
	}
	return store.Download{}
}

// drainEvents collects what the queue published while a fixture ran.
func drainEvents(events <-chan Event) []Event {
	var published []Event
drain:
	for {
		select {
		case event := <-events:
			published = append(published, event)
		default:
			break drain
		}
	}
	return published
}

func eventData(event Event) map[string]any {
	data, _ := event.Data.(map[string]any)
	return data
}

// A same-profile stop and restart bumps the scan epoch and leaves the rows and
// the verified checkpoint in place, so the finishing callback is refused. The
// claim must then go back in the queue by itself, be claimable again without an
// app restart, keep its verified prefix, and never publish the old run's late
// progress or completion.
func TestQueueRestartReleasesInterruptedClaim(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
	size := int64(download.PartSize)
	dl := queuedIntegrityJob(t, st, dir, download.PartSize)
	prefix := bytes.Repeat([]byte{11}, download.PartSize)
	digest := sha256.Sum256(prefix)
	if err := os.WriteFile(dl.Path, prefix, 0600); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveDownloadCheckpoint(dl, store.DownloadCheckpoint{DocumentID: 7, Size: size,
		PartSize: download.PartSize, Prefix: size, Digest: digest[:]}); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		q := &Queue{m: m}
		q.runDownload(t.Context(), dl, func(ctx context.Context, claim store.Download, progress func(int64, int64)) (vaultDownloadResult, error) {
			progress(1, size)
			entered <- struct{}{}
			<-release
			// A chunk and a completion that arrive after the restart.
			progress(size, size)
			return vaultDownloadResult{Bytes: size}, nil
		})
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the fixture fetch never started")
	}
	// A reconnect for the same account: the epoch moves, the manager builds a
	// fresh Self for the same id, and the rows and checkpoint stay.
	m.mu.Lock()
	m.vaultScanEpoch++
	m.self = &Self{ID: 42}
	m.mu.Unlock()
	close(release)
	<-done

	if row := downloadRow(t, st, dl.ID); row.State != store.DownloadQueued {
		t.Fatalf("interrupted claim state %q, want %q", row.State, store.DownloadQueued)
	}
	next, ok, err := st.ClaimNextDownload(time.Now().Unix())
	if !ok || err != nil || next.ID != dl.ID || next.VaultGeneration == dl.VaultGeneration {
		t.Fatalf("released claim not claimable again: %+v (was %+v) %v %v", next, dl, ok, err)
	}
	if cp, found, err := st.DownloadCheckpoint(next); err != nil || !found || cp.Prefix != size {
		t.Fatalf("verified prefix lost across the restart: %+v %v %v", cp, found, err)
	}
	published := drainEvents(events)
	queued := 0
	for _, event := range published {
		data := eventData(event)
		if data["state"] == store.DownloadQueued {
			queued++
		}
		if data["state"] == store.DownloadDone {
			t.Fatalf("the old run published a completion after the restart")
		}
		if done, ok := data["done"].(int64); ok && done == size && data["state"] == store.DownloadRunning {
			t.Fatalf("the old run published late progress after the restart")
		}
	}
	if queued != 1 {
		t.Fatalf("%d queued events, want exactly 1: %+v", queued, published)
	}
}

// Only the claim that lost its account boundary may be handed back. A retired
// login owns no rows, a pause is a decision, and a removal is a deletion: none
// of them may be turned back into queued work by an old run finishing late.
func TestQueueRestartLeavesOtherDecisionsAlone(t *testing.T) {
	cases := []struct {
		name string
		act  func(t *testing.T, st *store.Store, m *Manager, dl store.Download)
		want string // "" means the row is gone
	}{
		{"retired login", func(t *testing.T, st *store.Store, m *Manager, dl store.Download) {
			m.mu.Lock()
			m.logoutCleanup = wipeLogoutRows
			m.mu.Unlock()
		}, store.DownloadRunning},
		{"another account", func(t *testing.T, st *store.Store, m *Manager, dl store.Download) {
			m.mu.Lock()
			m.self = &Self{ID: 43}
			m.mu.Unlock()
		}, store.DownloadRunning},
		{"pause", func(t *testing.T, st *store.Store, m *Manager, dl store.Download) {
			if err := st.PauseDownload(dl.ID); err != nil {
				t.Fatal(err)
			}
		}, store.DownloadPaused},
		{"removal", func(t *testing.T, st *store.Store, m *Manager, dl store.Download) {
			if err := st.DeleteDownload(dl.ID); err != nil {
				t.Fatal(err)
			}
		}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			st := openIntegrityStore(t, dir)
			m := &Manager{st: st, dir: dir, hub: NewHub(), state: StateReady, self: &Self{ID: 42}}
			dl := queuedIntegrityJob(t, st, dir, 42)
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()
			entered := make(chan struct{}, 1)
			release := make(chan struct{})
			done := make(chan struct{})
			go func() {
				defer close(done)
				q := &Queue{m: m}
				q.runDownload(t.Context(), dl, func(ctx context.Context, claim store.Download, progress func(int64, int64)) (vaultDownloadResult, error) {
					progress(1, 42)
					entered <- struct{}{}
					<-release
					return vaultDownloadResult{Bytes: 42}, nil
				})
			}()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("the fixture fetch never started")
			}
			tc.act(t, st, m, dl)
			m.mu.Lock()
			m.vaultScanEpoch++
			m.mu.Unlock()
			close(release)
			<-done
			if row := downloadRow(t, st, dl.ID); row.State != tc.want {
				t.Fatalf("state %q, want %q", row.State, tc.want)
			}
			for _, event := range drainEvents(events) {
				if data := eventData(event); data["state"] == store.DownloadQueued {
					t.Fatalf("%s turned a decided row back into queued work", tc.name)
				}
			}
		})
	}
}
