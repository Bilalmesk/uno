package tg

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"uno/internal/store"
)

func TestPeerProfileCountCommitDrainsBeforeLogoutWipe(t *testing.T) {
	m := dialogPageManager(t)
	key := "channel:7"
	if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 7, Members: 47}); err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 2}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.state == StateReady && m.self != nil
	}
	entered, release := make(chan struct{}), make(chan struct{})
	type outcome struct {
		admitted bool
		err      error
	}
	committed := make(chan outcome, 1)
	go func() {
		admitted, err := m.commitPeerProfileCount(current, func() error {
			close(entered)
			<-release
			count := 999
			return m.st.SetPeerMembers(key, &count)
		})
		committed <- outcome{admitted, err}
	}()
	<-entered
	// Retirement can proceed without waiting for SQL under the manager mutex.
	m.mu.Lock()
	m.state, m.self = StateNeedPhone, nil
	m.mu.Unlock()
	wipeStarted, wiped := make(chan struct{}), make(chan error, 1)
	go func() {
		close(wipeStarted)
		wiped <- m.logoutCache().wipeRows()
	}()
	<-wipeStarted
	select {
	case err := <-wiped:
		close(release)
		<-committed
		t.Fatalf("wipe passed an admitted profile-count write: %v", err)
	case <-time.After(30 * time.Millisecond):
	}
	close(release)
	if got := <-committed; !got.admitted || got.err != nil {
		t.Fatalf("admitted count did not drain: %+v", got)
	}
	if err := <-wiped; err != nil {
		t.Fatal(err)
	}
	if _, err := m.st.GetPeer(key); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("wipe left the old peer row: %v", err)
	}
	called := false
	admitted, err := m.commitPeerProfileCount(current, func() error {
		called = true
		return nil
	})
	if admitted || called || err != nil {
		t.Fatalf("retired commit entered the store: %v %v %v", admitted, called, err)
	}
}
