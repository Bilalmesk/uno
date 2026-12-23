package tg

import (
	"context"
	"errors"
	"testing"
	"time"
)

// A refresh that cannot have the walk waits for it. It must not wait past its
// own deadline, and it must not wait forever: the request it is serving holds
// one of the eight IPC slots, so eight waiters are the whole pool and every
// other request is answered "busy".
func TestABlockedDialogRefreshGivesUpAtTheBound(t *testing.T) {
	m := dialogPageManager(t)
	m.dialogSyncWait = 40 * time.Millisecond
	release, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the first walk takes the slot: %v", err)
	}
	started := time.Now()
	if _, err := m.beginDialogSync(context.Background()); !errors.Is(err, ErrDialogSyncBusy) {
		t.Fatalf("a second walk has to be refused with the busy error, got %v", err)
	}
	if waited := time.Since(started); waited > time.Second {
		t.Fatalf("the wait has to end at the bound, took %s", waited)
	}
	release()
	again, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the slot has to be free once the walk is done: %v", err)
	}
	again()
}

func TestADialogRefreshWaiterHonoursItsOwnDeadline(t *testing.T) {
	m := dialogPageManager(t)
	m.dialogSyncWait = 5 * time.Second
	release, err := m.beginDialogSync(context.Background())
	if err != nil {
		t.Fatalf("the first walk takes the slot: %v", err)
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	started := time.Now()
	if _, err := m.beginDialogSync(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a waiter has to return at its own deadline, got %v", err)
	}
	if waited := time.Since(started); waited > time.Second {
		t.Fatalf("it waited %s, past its own deadline", waited)
	}
}
