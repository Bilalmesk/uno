package tg

import (
	"context"
	"errors"
	"fmt"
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

func TestALongGapTellsTheUserWhatTheReloadActuallyDid(t *testing.T) {
	for _, outcome := range []string{"refreshed", "partial", "failed", "retired"} {
		t.Run(outcome, func(t *testing.T) {
			hub := NewHub()
			events, unsubscribe := hub.Subscribe()
			defer unsubscribe()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			gaps := newGapRecovery()
			started := make(chan struct{})
			release := make(chan struct{})
			exited := make(chan struct{})
			go func() {
				defer close(exited)
				gaps.run(ctx, func(ctx context.Context) error {
					close(started)
					select {
					case <-release:
					case <-ctx.Done():
						return ctx.Err()
					}
					switch outcome {
					case "failed":
						return errors.New("synthetic refresh failure")
					case "partial":
						return errCatchUpPartial
					}
					return nil
				}, func(r gapReason, status string) {
					hub.Publish(gapNotice(r, status))
				})
			}()
			gaps.request(gapGlobal)
			awaitGap(t, started)
			select {
			case ev := <-events:
				t.Fatalf("announced the outcome while the reload was still pending: %+v", ev)
			default:
			}
			if outcome != "retired" {
				close(release)
				ev := awaitGap(t, events)
				data, _ := ev.Data.(map[string]string)
				wantText := gapNoticeFailedText
				if outcome == "partial" {
					wantText = gapNoticePartialText
				}
				if ev.Type != "notice" || data["kind"] != "catch-up-fallback" ||
					data["reason"] != "global-gap" || data["outcome"] != outcome || data["text"] != wantText {
					t.Fatalf("unexpected notice for %s: %+v", outcome, ev)
				}
			}
			cancel()
			awaitGap(t, exited)
			select {
			case ev := <-events:
				t.Fatalf("duplicate or retired notice: %+v", ev)
			default:
			}
		})
	}
}

// The chat list and the history behind it fail separately. A list that came
// back is current, so "couldn't refresh your chat list" would be false; saying
// nothing would claim a catch-up that did not finish. The pass has to report
// the third thing it can be: partial.
func TestAChatListThatRefreshesOverHistoryThatDoesNot(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for i, peer := range []string{"user:1", "user:2", "user:3"} {
		if err := st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: i + 1, OrderTS: int64(10 - i)}); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manager{st: st, hub: NewHub()}
	m.catchUpDialogs = func(context.Context) error { return nil } // the chat list landed
	var asked []string
	m.catchUpHistory = func(_ context.Context, peerKey string, _, _ int) ([]store.Message, error) {
		asked = append(asked, peerKey)
		if peerKey == "user:2" {
			return nil, errors.New("synthetic history failure")
		}
		return nil, nil
	}

	err = m.syncAndCatchUp(t.Context())
	if !errors.Is(err, errCatchUpPartial) {
		t.Fatalf("a refreshed chat list over failed history reported %v, want errCatchUpPartial", err)
	}
	if len(asked) != 3 {
		t.Fatalf("catch-up asked for %d chats, want all 3: %v", len(asked), asked)
	}
	if outcome := reloadGap(t.Context(), m.syncAndCatchUp); outcome != "partial" {
		t.Fatalf("reloadGap reported %q for a chat list that refreshed over failed history", outcome)
	}
	notice := gapNotice(gapGlobal, "partial")
	data, _ := notice.Data.(map[string]string)
	if data["outcome"] != "partial" || data["text"] != gapNoticePartialText {
		t.Fatalf("partial notice = %+v", notice)
	}

	// The same pass with every history fetch landing is a finished catch-up,
	// so the partial outcome above is not simply what this path always says.
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) { return nil, nil }
	if err := m.syncAndCatchUp(t.Context()); err != nil {
		t.Fatalf("a catch-up where everything landed reported %v", err)
	}
	if outcome := reloadGap(t.Context(), m.syncAndCatchUp); outcome != "refreshed" {
		t.Fatalf("reloadGap reported %q for a finished catch-up", outcome)
	}
}

func TestGapRefreshDoesNotPublishPerPassFailure(t *testing.T) {
	hub := NewHub()
	events, unsubscribe := hub.Subscribe()
	defer unsubscribe()
	m := &Manager{hub: hub} // A disconnected fake; no Telegram requests.
	if err := m.syncAndCatchUp(t.Context()); err == nil {
		t.Fatal("disconnected fallback returned success")
	}
	if m.lastSyncErr == "" || m.lastSyncAt == 0 {
		t.Fatal("disconnected fallback did not record its dialog refresh status")
	}
	select {
	case ev := <-events:
		t.Fatalf("a fallback pass published a separate failure notice: %+v", ev)
	default:
	}
	if err := m.SyncDialogs(t.Context()); err == nil {
		t.Fatal("disconnected manual refresh returned success")
	}
	if ev := awaitGap(t, events); ev.Type != "notice" {
		t.Fatalf("manual refresh notice = %+v", ev)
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

// A gap that lands while the chat-list walk is already running is not a failed
// refresh: the walk in flight publishes the list. Reporting it as one put "Uno
// couldn't refresh your chat list" in front of a reader whose list was coming.
func TestAGapDuringAWalkIsNotAFailedRefresh(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for i, peer := range []string{"user:1", "user:2"} {
		if err := st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: i + 1, OrderTS: int64(10 - i)}); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manager{st: st, hub: NewHub()}
	m.catchUpDialogs = func(context.Context) error { return ErrDialogSyncBusy }
	asked := 0
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		asked++
		return nil, nil
	}

	if err := m.syncAndCatchUp(t.Context()); err != nil {
		t.Fatalf("a walk already running is not a failure of the catch-up: %v", err)
	}
	if asked != 2 {
		t.Fatalf("the history this pass owns still has to run, asked for %d chats", asked)
	}
	if outcome := reloadGap(t.Context(), m.syncAndCatchUp); outcome == "failed" {
		t.Fatal("the reader was told the chat list could not be refreshed while it was being refreshed")
	}

	// And it does not hide a real failure: history that fails under a walk that
	// is running is still the partial outcome.
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		return nil, errors.New("synthetic history failure")
	}
	if outcome := reloadGap(t.Context(), m.syncAndCatchUp); outcome != "partial" {
		t.Fatalf("a walk running over failed history reported %q, want partial", outcome)
	}
}
