package download

import (
	"sync"
	"testing"
	"time"
)

// The gate is one pause shared by every bulk path, so it is written from one
// goroutine while another is parked in Wait on it. The race detector caught the
// unsynchronised timestamp; this test drives the same shape on purpose, so a
// regression is named here rather than in a Linux core run three PRs later.
func TestTheGateCanBeNotedWhileAnotherPathWaits(t *testing.T) {
	var g Gate
	var wg sync.WaitGroup

	// One waiter, cancelling itself when the pause is over.
	wg.Add(1)
	go func() {
		defer wg.Done()
		deadline := time.Now().Add(2 * time.Second)
		g.Wait(func() bool { return time.Now().After(deadline) })
	}()

	// Writers extending the pause while it waits.
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			g.Note(time.Millisecond, "test")
			g.Until()
			g.Restore(time.Now().Add(time.Millisecond), "restore")
		}()
	}
	wg.Wait()
}

// A cancelled context during the wait returns false rather than parking for the
// whole pause: the callers all break their loop on that answer.
func TestAWaitThatIsCancelledStopsWaiting(t *testing.T) {
	var g Gate
	g.Note(time.Minute, "long pause")
	start := time.Now()
	if g.Wait(func() bool { return true }) {
		t.Fatal("a cancelled wait reported that the pause was over")
	}
	if held := time.Since(start); held > time.Second {
		t.Fatalf("a cancelled wait held for %v", held)
	}
}
