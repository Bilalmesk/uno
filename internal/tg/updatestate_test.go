package tg

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"github.com/gotd/td/telegram/updates"

	"uno/internal/store"
)

// The update state is the difference between a client that replays what it
// missed and one that silently drops it. These tests hold the storage half:
// the numbers must survive a restart, each channel must keep its own counter,
// and a corrupt row must not stop the core from starting.

func newStateStore(t *testing.T) (kvUpdatesState, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return kvUpdatesState{st: st}, st
}

func TestUpdateStateIsEmptyOnAFirstRun(t *testing.T) {
	k, _ := newStateStore(t)
	state, found, err := k.GetState(context.Background(), 42)
	if err != nil {
		t.Fatalf("GetState: %v", err)
	}
	if found {
		t.Fatalf("a fresh store reported a state: %+v", state)
	}
	if _, ok, err := k.GetChannelPts(context.Background(), 42, 100); err != nil || ok {
		t.Fatalf("a fresh store reported a channel pts: ok=%v err=%v", ok, err)
	}
}

func TestUpdateStateSurvivesARestart(t *testing.T) {
	k, st := newStateStore(t)
	ctx := context.Background()
	if err := k.SetState(ctx, 42, updates.State{Pts: 1000, Qts: 5, Date: 1700000000, Seq: 7}); err != nil {
		t.Fatalf("SetState: %v", err)
	}
	// A new manager over the same store is what a restart looks like.
	reopened := kvUpdatesState{st: st}
	got, found, err := reopened.GetState(ctx, 42)
	if err != nil || !found {
		t.Fatalf("state did not survive: found=%v err=%v", found, err)
	}
	if got != (updates.State{Pts: 1000, Qts: 5, Date: 1700000000, Seq: 7}) {
		t.Fatalf("state came back wrong: %+v", got)
	}
}

func TestSingleFieldSettersKeepTheRest(t *testing.T) {
	k, _ := newStateStore(t)
	ctx := context.Background()
	if err := k.SetState(ctx, 42, updates.State{Pts: 10, Qts: 2, Date: 100, Seq: 3}); err != nil {
		t.Fatal(err)
	}
	if err := k.SetPts(ctx, 42, 11); err != nil {
		t.Fatal(err)
	}
	if err := k.SetDateSeq(ctx, 42, 200, 4); err != nil {
		t.Fatal(err)
	}
	got, _, _ := k.GetState(ctx, 42)
	want := updates.State{Pts: 11, Qts: 2, Date: 200, Seq: 4}
	if got != want {
		t.Fatalf("state is %+v, want %+v", got, want)
	}
}

func TestEachChannelKeepsItsOwnCounter(t *testing.T) {
	k, _ := newStateStore(t)
	ctx := context.Background()
	if err := k.SetChannelPts(ctx, 42, 100, 50); err != nil {
		t.Fatal(err)
	}
	if err := k.SetChannelPts(ctx, 42, 200, 900); err != nil {
		t.Fatal(err)
	}
	if err := k.SetState(ctx, 42, updates.State{Pts: 7}); err != nil {
		t.Fatal(err)
	}
	if pts, ok, _ := k.GetChannelPts(ctx, 42, 100); !ok || pts != 50 {
		t.Fatalf("channel 100 has pts %d, want 50", pts)
	}
	if pts, ok, _ := k.GetChannelPts(ctx, 42, 200); !ok || pts != 900 {
		t.Fatalf("channel 200 has pts %d, want 900", pts)
	}
	// The common box is a separate sequence and must not be touched by either.
	if state, _, _ := k.GetState(ctx, 42); state.Pts != 7 {
		t.Fatalf("the common box pts became %d, want 7", state.Pts)
	}
	// Another account is another set of numbers.
	if _, ok, _ := k.GetChannelPts(ctx, 43, 100); ok {
		t.Fatal("a channel pts leaked between accounts")
	}
}

func TestForEachChannelsHandsEveryTrackedChannelBack(t *testing.T) {
	k, _ := newStateStore(t)
	ctx := context.Background()
	if err := k.SetChannelPts(ctx, 42, 100, 50); err != nil {
		t.Fatal(err)
	}
	if err := k.SetChannelPts(ctx, 42, 200, 900); err != nil {
		t.Fatal(err)
	}
	seen := map[int64]int{}
	if err := k.ForEachChannels(ctx, 42, func(_ context.Context, id int64, pts int) error {
		seen[id] = pts
		return nil
	}); err != nil {
		t.Fatalf("ForEachChannels: %v", err)
	}
	if len(seen) != 2 || seen[100] != 50 || seen[200] != 900 {
		t.Fatalf("channels came back as %v", seen)
	}
}

func TestACorruptStateRowStartsFreshInsteadOfFailing(t *testing.T) {
	k, st := newStateStore(t)
	ctx := context.Background()
	if err := st.PutKV(stateKey(42), "not json"); err != nil {
		t.Fatal(err)
	}
	if _, found, err := k.GetState(ctx, 42); err != nil || found {
		t.Fatalf("a corrupt row was not treated as a first run: found=%v err=%v", found, err)
	}
	if err := st.PutKV(channelsKey(42), "{{{"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := k.GetChannelPts(ctx, 42, 100); ok {
		t.Fatal("a corrupt channel row produced a pts")
	}
}

// A refresh that works closes the gaps that made it necessary, so it says
// nothing at all: the old code told people "some updates could not be replayed"
// for a routine resync of their own chat list. Only a refresh that could not
// finish is worth a line, and the line is about the chat list.
func TestAFallbackRefreshStaysQuietUnlessItFails(t *testing.T) {
	for _, outcome := range []string{"refreshed", "failed", "retired"} {
		t.Run(outcome, func(t *testing.T) {
			hub := NewHub()
			events, unsubscribe := hub.Subscribe()
			defer unsubscribe()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()

			started := make(chan struct{})
			done := make(chan struct{})
			var release sync.Once
			unblock := func() { release.Do(func() { close(done) }) }
			m := &Manager{hub: hub, runContext: ctx}
			defer func() { unblock(); m.background.Wait() }()
			m.reloadForGap = func(context.Context) error {
				close(started)
				<-done
				if outcome == "failed" {
					return errors.New("synthetic refresh failure")
				}
				return nil
			}

			m.catchUpFellBack("too many updates were missed to replay them")
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("did not attempt to refresh chats")
			}
			select {
			case ev := <-events:
				t.Fatalf("announced something while the reload was still pending: %+v", ev)
			default:
			}
			if outcome == "retired" {
				cancel()
			}
			unblock()
			m.background.Wait()

			if outcome != "failed" {
				select {
				case ev := <-events:
					t.Fatalf("a %s refresh must say nothing to the reader: %+v", outcome, ev)
				default:
				}
				return
			}
			select {
			case ev := <-events:
				data, _ := ev.Data.(map[string]string)
				if ev.Type != "notice" || data["kind"] != "catch-up-fallback" || data["outcome"] != "failed" {
					t.Fatalf("unexpected notice: %+v", ev)
				}
				if strings.Contains(data["text"], "replayed") {
					t.Fatalf("the notice still talks about replayed updates: %q", data["text"])
				}
				if data["text"] == "" {
					t.Fatal("a refresh that could not finish said nothing")
				}
			default:
				t.Fatal("a refresh that could not finish must say so")
			}
			select {
			case ev := <-events:
				t.Fatalf("duplicate notice: %+v", ev)
			default:
			}
		})
	}
}

// Three gaps while the connection settles are one reason to resync, not three:
// one refresh runs at a time, and the other two join it instead of starting
// their own.
func TestGapsDuringOneRefreshAreCoalesced(t *testing.T) {
	hub := NewHub()
	events, unsubscribe := hub.Subscribe()
	defer unsubscribe()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	var mu sync.Mutex
	runs := 0
	started := make(chan struct{}, 4)
	done := make(chan struct{})
	var release sync.Once
	unblock := func() { release.Do(func() { close(done) }) }
	m := &Manager{hub: hub, runContext: ctx}
	defer func() { unblock(); m.background.Wait() }()
	m.reloadForGap = func(context.Context) error {
		mu.Lock()
		runs++
		mu.Unlock()
		started <- struct{}{}
		<-done
		return nil
	}

	m.catchUpFellBack("a channel was too far behind to replay")
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("did not attempt to refresh chats")
	}
	m.catchUpFellBack("the stored update state was gone")
	m.catchUpFellBack("too many updates were missed to replay them")
	unblock()
	m.background.Wait()

	mu.Lock()
	got := runs
	mu.Unlock()
	if got != 1 {
		t.Fatalf("three gaps started %d refreshes, want one", got)
	}
	select {
	case ev := <-events:
		t.Fatalf("a refresh that worked reported something: %+v", ev)
	default:
	}
}

// fakeUpdater stands in for gotd's updates.Manager: it records what it is
// handed and stays running until its context ends, which is what the real one
// does.
type fakeUpdater struct {
	mu      sync.Mutex
	handled []string
	runs    int
	running chan struct{}
}

func newFakeUpdater() *fakeUpdater {
	return &fakeUpdater{running: make(chan struct{}, 8)}
}

func (f *fakeUpdater) Handle(_ context.Context, u tg.UpdatesClass) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.handled = append(f.handled, fmt.Sprintf("%T", u))
	return nil
}

func (f *fakeUpdater) Run(ctx context.Context, _ updates.API, _ int64, _ updates.AuthOptions) error {
	f.mu.Lock()
	f.runs++
	f.mu.Unlock()
	f.running <- struct{}{}
	<-ctx.Done()
	return ctx.Err()
}

func (f *fakeUpdater) handledCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.handled)
}

// A reconnect must leave the update loop running. The loop belongs to a
// connection, so the first one dies with its context; the second connection has
// to start a new one, and updates have to keep being applied. A single loop
// started once would exit on the first network drop and never come back, and
// live updates would stop until the app restarted, with nothing erroring.
func TestReconnectKeepsTheUpdateLoopRunning(t *testing.T) {
	_, st := newStateStore(t)
	disp := tg.NewUpdateDispatcher()
	first, second := newFakeUpdater(), newFakeUpdater()
	queue := []*fakeUpdater{first, second}
	m := &Manager{st: st, hub: NewHub(), dispatcher: &disp, runContext: context.Background()}
	m.newUpdater = func() updateApplier {
		next := queue[0]
		queue = queue[1:]
		return next
	}

	// First connection.
	ctx1, cancel1 := context.WithCancel(context.Background())
	m.startUpdater(ctx1, nil, 42)
	select {
	case <-first.running:
	case <-time.After(2 * time.Second):
		t.Fatal("the first connection never started its update loop")
	}
	if got := m.currentUpdater(); got == nil {
		t.Fatal("updates are not routed through the running loop")
	}
	cancel1()
	waitFor(t, func() bool { return m.currentUpdater() == nil })
	if first.handledCount() != 0 {
		t.Fatal("the first loop handled something after it was cancelled")
	}

	// Between connections updates must still reach the dispatcher, not vanish.
	if err := m.handleRawUpdates(context.Background(), &tg.UpdateShortMessage{ID: 1}); err != nil {
		t.Fatalf("an update between connections failed: %v", err)
	}

	// Second connection: a new loop, and it must be the one taking updates.
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	m.startUpdater(ctx2, nil, 42)
	select {
	case <-second.running:
	case <-time.After(2 * time.Second):
		t.Fatal("a reconnect did not start a new update loop, so live updates stop until a restart")
	}
	if err := m.handleRawUpdates(context.Background(), &tg.UpdateShortMessage{ID: 2}); err != nil {
		t.Fatalf("an update after a reconnect failed: %v", err)
	}
	if second.handledCount() != 1 {
		t.Fatalf("the second connection's loop handled %d updates, want 1", second.handledCount())
	}
	if first.handledCount() != 0 {
		t.Fatal("the dead loop from the first connection is still receiving updates")
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition did not hold in time")
}
