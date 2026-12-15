package tg

import (
	"context"
	"testing"
	"time"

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

// When the replay is impossible, the user is told and the chats are reloaded.
// Silence here is the failure that matters: a gap that is pretended away is a
// client that quietly loses messages.
func TestALongGapReloadsAndSaysSo(t *testing.T) {
	k, st := newStateStore(t)
	_ = k
	hub := NewHub()
	events, cancel := hub.Subscribe()
	defer cancel()
	m := &Manager{st: st, hub: hub, runContext: context.Background()}
	reloaded := make(chan struct{}, 1)
	m.reloadForGap = func(context.Context) error {
		reloaded <- struct{}{}
		return nil
	}
	m.catchUpFellBack("too many updates were missed to replay them")

	select {
	case ev := <-events:
		if ev.Type != "notice" {
			t.Fatalf("event type is %q, want notice", ev.Type)
		}
		data, _ := ev.Data.(map[string]string)
		if data["kind"] != "catch-up-fallback" {
			t.Fatalf("the notice is not marked as a catch-up fallback: %+v", data)
		}
		if data["text"] == "" {
			t.Fatal("the notice says nothing")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a long gap published no notice, so the user is never told the replay failed")
	}
	select {
	case <-reloaded:
	case <-time.After(2 * time.Second):
		t.Fatal("a long gap did not reload the chats")
	}
}
