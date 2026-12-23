package tg

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// A throttle on a history page is a pause, not a failure: the page is asked
// for again once the shared gate opens, and the window never sees a refresh
// failure for it.
func TestHistoryPageWaitsOnTheFloodGateInsteadOfFailing(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	peer := &tg.PeerChannel{ChannelID: 9}
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	calls := 0
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		if calls == 1 {
			return nil, tgerr.New(420, "FLOOD_WAIT_0")
		}
		return &tg.MessagesChannelMessages{Messages: []tg.MessageClass{
			&tg.Message{ID: 101, PeerID: peer, Message: "after the wait"},
		}, Count: 100}, nil
	})
	page, err := m.readMessagePage(t.Context(), fixture, key, 0, 3, func() bool { return true })
	if err != nil {
		t.Fatalf("a throttled page ended the read: %v", err)
	}
	if len(page.Messages) != 1 || page.Messages[0].MsgID != 101 {
		t.Fatalf("page after the wait: %+v", page)
	}
	if calls != 2 {
		t.Fatalf("throttled page asked %d times, want the same page once more", calls)
	}
	// The walk waited the throttle out, so the pause is behind us by now: what
	// matters is that it was put on the gate and that it was this read's.
	until, reason := m.gate.Until()
	if reason != "history flood wait" || !until.After(start) {
		t.Fatalf("throttle did not reach the shared gate: %s until %s", reason, until)
	}
	if stored, ok := st.GetKV(floodKey); !ok || stored == "" {
		t.Fatalf("throttle was not persisted for a relaunch: %q %v", stored, ok)
	}
}

// A page that is not throttled is not retried, and its own error is what the
// caller sees.
func TestHistoryPageDoesNotRetryAnOrdinaryFailure(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	refusal := errors.New("synthetic ordinary failure")
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		return nil, refusal
	})
	if _, err := m.readMessagePage(t.Context(), fixture, key, 0, 3, func() bool { return true }); !errors.Is(err, refusal) {
		t.Fatalf("ordinary failure was rewritten: %v", err)
	}
	if calls != 1 {
		t.Fatalf("ordinary failure asked %d times, want once", calls)
	}
}

// A wait that outlives the retry budget stays a wait: the caller reports the
// throttle, never a failed refresh.
func TestHistoryPageReportsAnUnendingWaitAsAWait(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		return nil, tgerr.New(420, "FLOOD_WAIT_0")
	})
	_, err := m.readMessagePage(t.Context(), fixture, key, 0, 3, func() bool { return true })
	var wait *WaitError
	if !errors.As(err, &wait) {
		t.Fatalf("an unending wait was reported as something else: %v", err)
	}
	if calls != historyFloodAttempts {
		t.Fatalf("asked %d times, want the %d-attempt budget", calls, historyFloodAttempts)
	}
}

// A throttle that arrives after the reader left, or after the account signed
// out, belongs to nobody: it must not pause the gate the next account uses, and
// it must not be stored for a relaunch.
func TestLateThrottleFromARetiredViewDoesNotReachTheGate(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	// The read is still current when it starts and when its reply lands, and the
	// account is gone by the time the throttle is handled: exactly the window
	// where a late wait could leak onto the next account's gate.
	checks := 0
	live := func() bool { checks++; return checks <= 2 }
	calls := 0
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		return nil, tgerr.New(420, "FLOOD_WAIT_30")
	})
	_, err := m.readMessagePage(t.Context(), fixture, key, 0, 3, live)
	if !errors.Is(err, errStaleLinkRead) {
		t.Fatalf("a retired view's throttle was reported as a page result: %v", err)
	}
	if calls != 1 {
		t.Fatalf("a retired view asked again %d times", calls)
	}
	if until, reason := m.gate.Until(); !until.IsZero() || reason != "" {
		t.Fatalf("a retired view put %q until %s on the shared gate", reason, until)
	}
	if stored, ok := st.GetKV(floodKey); ok && stored != "" {
		t.Fatalf("a retired view stored its throttle for the next account: %q", stored)
	}
}

// A wait longer than the read has left is reported at once instead of slept
// into the deadline: three attempts bound the requests, not the waiting.
func TestAWaitLongerThanTheReadHasLeftIsReportedAtOnce(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		return nil, tgerr.New(420, "FLOOD_WAIT_3600")
	})
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	start := time.Now()
	_, err := m.readMessagePage(ctx, fixture, key, 0, 3, func() bool { return true })
	var wait *WaitError
	if !errors.As(err, &wait) {
		t.Fatalf("an hour-long wait was not reported as a wait: %v", err)
	}
	if took := time.Since(start); took > time.Second {
		t.Fatalf("an hour-long wait was slept for %s instead of reported", took)
	}
	if calls != 1 {
		t.Fatalf("asked %d times for a wait that outlasts the read", calls)
	}
	until, reason := m.gate.Until()
	if reason != "history flood wait" || time.Until(until) < 59*time.Minute {
		t.Fatalf("server pause lost because this read needed to return: %q until %s", reason, until)
	}
	if saved, ok := st.GetKV(floodKey); !ok || saved == "" {
		t.Fatal("long server wait was not saved")
	}
	// A second independent read must report the still-running wait, not
	// issue another RPC or sleep until its own deadline.
	checkPaused := func(manager *Manager) {
		t.Helper()
		next, finish := context.WithTimeout(t.Context(), 2*time.Second)
		defer finish()
		_, e := manager.readMessagePage(next, fixture, key, 0, 3, func() bool { return true })
		var pending *WaitError
		if !errors.As(e, &pending) || pending.D < 59*time.Minute || calls != 1 {
			t.Fatalf("paused read retried or hid the wait: %v calls=%d", e, calls)
		}
	}
	checkPaused(m)
	// Reconstruct the queue with a fresh manager and the same disposable
	// store, exercising the actual persisted-gate restore entry point.
	relaunched := &Manager{st: st, hub: NewHub()}
	NewQueue(relaunched)
	checkPaused(relaunched)
}

// Retire the manager after the RPC has returned and the view callback is
// admitted, but before the pause can be committed. A callback that was true
// when queried cannot authorize a write into a replacement account.
func TestHistoryFloodCommitRejectsRetirementDuringAdmission(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	m.self, m.state = &Self{ID: 42}, StateReady
	admitted := make(chan struct{})
	resume := make(chan struct{})
	checks := 0
	current := func() bool {
		checks++
		if checks == 3 {
			close(admitted)
			<-resume
		}
		return true
	}
	fixture := historyWireFunc(func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		return nil, tgerr.New(420, "FLOOD_WAIT_3600")
	})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, e := m.readMessagePage(ctx, fixture, key, 0, 3, current)
		done <- e
	}()
	select {
	case <-admitted:
		m.mu.Lock()
		m.self = &Self{ID: 43}
		m.vaultScanEpoch++
		m.mu.Unlock()
		close(resume)
	case err := <-done:
		t.Fatalf("returned before testing the admission/retirement boundary: %v", err)
	case <-ctx.Done():
		close(resume)
		t.Fatal("did not reach commit admission")
	}
	select {
	case err := <-done:
		if !errors.Is(err, errStaleLinkRead) {
			t.Fatalf("retired history wait: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("retired scope did not finish")
	}
	if until, _ := m.gate.Until(); !until.IsZero() {
		t.Fatal("replacement account inherited a late pause")
	}
	if _, ok := st.GetKV(floodKey); ok {
		t.Fatal("retired pause reached durable storage")
	}
}
