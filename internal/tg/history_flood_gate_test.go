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
	until, reason := m.gate.Until()
	if reason != "history flood wait" || !until.After(time.Now()) {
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
