package tg

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// A refresh that cannot have the walk is refused at once, not queued behind it.
// The request it serves holds one of the eight IPC slots for the whole wait, so
// eight queued refreshes were the entire pool: every other request, including
// one that needed nothing from Telegram, was answered "busy", and from the
// window that is a hang.
func TestABlockedDialogRefreshIsRefusedAtOnce(t *testing.T) {
	m := dialogPageManager(t)
	release, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the first walk takes the slot: %v", err)
	}
	started := time.Now()
	for i := range 8 {
		if _, err := m.beginDialogSync(context.Background()); !errors.Is(err, ErrDialogSyncBusy) {
			t.Fatalf("refresh %d has to be refused with the busy error, got %v", i, err)
		}
	}
	if waited := time.Since(started); waited > 100*time.Millisecond {
		t.Fatalf("eight refreshes spent %s behind the walk; a refusal has to be immediate", waited)
	}
	release()
	again, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the slot has to be free once the walk is done: %v", err)
	}
	again()
}

// The refusal is not a deadline that happens to be short: a caller with a long
// deadline is refused immediately too, because the answer it can give from the
// cache is already on screen and waiting for the walk buys it nothing.
func TestADialogRefreshDoesNotQueueOnItsOwnDeadline(t *testing.T) {
	m := dialogPageManager(t)
	release, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the first walk takes the slot: %v", err)
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	started := time.Now()
	if _, err := m.beginDialogSync(ctx); !errors.Is(err, ErrDialogSyncBusy) {
		t.Fatalf("a refresh behind a walk has to be refused at once, got %v", err)
	}
	if waited := time.Since(started); waited > 100*time.Millisecond {
		t.Fatalf("it waited %s, which is a queue again", waited)
	}
}

// The refusal holds under a burst rather than one at a time, which is the shape
// the window actually produces: several refreshes arrive while a walk runs.
func TestARefreshBurstBehindAWalkAllReturnAtOnce(t *testing.T) {
	m := dialogPageManager(t)
	release, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the first walk takes the slot: %v", err)
	}
	defer release()
	var wg sync.WaitGroup
	results := make(chan error, 7)
	started := time.Now()
	for range 7 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := m.beginDialogSync(context.Background())
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	for err := range results {
		if !errors.Is(err, ErrDialogSyncBusy) {
			t.Fatalf("a refresh in the burst was not refused: %v", err)
		}
	}
	if waited := time.Since(started); waited > 200*time.Millisecond {
		t.Fatalf("the burst took %s; the pool would have been held that long", waited)
	}
}
