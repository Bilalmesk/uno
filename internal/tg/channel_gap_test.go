package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/telegram/updates"

	"uno/internal/store"
)

// historyServer answers gap refetches the way Telegram does: one page of
// messages strictly older than before, newest first, with the cursor the page
// left off at. It records every request so a test can see the walk itself.
type historyServer struct {
	top   int // newest message id in the channel
	calls []int
}

func (s *historyServer) page(_ context.Context, _ string, before, limit int) (MessagePage, error) {
	s.calls = append(s.calls, before)
	highest := before - 1
	if highest > s.top {
		highest = s.top
	}
	var page MessagePage
	for id := highest; id > 0 && len(page.Messages) < limit; id-- {
		page.Messages = append(page.Messages, store.Message{PeerKey: "channel:5", MsgID: id})
	}
	if len(page.Messages) == 0 {
		return MessagePage{}, nil
	}
	page.NextBefore = page.Messages[len(page.Messages)-1].MsgID
	return page, nil
}

// A channel gap is recovered by paging the channel's history from the top
// message back to the newest message this machine already has. The walk has to
// stop there: a refetch that keeps going past it re-downloads the whole channel
// on every gap, and one that stops early leaves the gap in place.
func TestChannelGapPagesBackToTheNewestStoredMessage(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 700

	fetched, reached, err := m.recoverChannelGap(context.Background(), updates.ChannelGap{
		ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700,
	})
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if !reached {
		t.Fatal("a walk that reached the newest stored message reported itself incomplete")
	}
	// 700 down to 480 is three pages of 100: 700-601, 600-501, 500-401.
	if fetched != 300 {
		t.Fatalf("fetched %d messages, want 300 (three pages of 100)", fetched)
	}
	if len(server.calls) != 3 {
		t.Fatalf("asked for %d pages (%v), want 3: the walk did not stop where the store ends",
			len(server.calls), server.calls)
	}
	if server.calls[0] != 701 {
		t.Fatalf("first request started at %d, want 701 (the top message is part of the gap)",
			server.calls[0])
	}
}

// A gap wider than the budget is not a reason to page a whole channel in the
// background. It is a reason to stop and say how far the walk got.
func TestChannelGapStopsAtTheMessageBudget(t *testing.T) {
	m, server := gapManager(t, 0)
	server.top = 100000

	fetched, reached, err := m.recoverChannelGap(context.Background(), updates.ChannelGap{
		ChannelID: 5, LocalPts: 100, RemotePts: 999999, TopMessage: 100000,
	})
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if reached {
		t.Fatal("a walk that ran out of budget reported itself complete")
	}
	if fetched != channelGapBudget {
		t.Fatalf("fetched %d messages, want the %d budget", fetched, channelGapBudget)
	}
}

// The end of a channel's history is not a failure: there is nothing older to
// ask for, and the walk is done.
func TestChannelGapAtTheBeginningIsComplete(t *testing.T) {
	m, server := gapManager(t, 0)
	server.top = 3

	fetched, reached, err := m.recoverChannelGap(context.Background(), updates.ChannelGap{
		ChannelID: 5, LocalPts: 1, RemotePts: 4, TopMessage: 3,
	})
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if !reached {
		t.Fatal("a walk that reached the channel's first message reported itself incomplete")
	}
	if fetched != 3 {
		t.Fatalf("fetched %d messages, want 3", fetched)
	}
}

// The gap payload is what makes a per-channel refetch possible, so it has to
// survive the queue: one entry per channel, the latest wins, and a gap that
// arrives while a pass is running is not dropped by that pass finishing.
func TestChannelGapsAreKeptPerChannelAndCoalesced(t *testing.T) {
	gaps := newGapRecovery()
	gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 1, RemotePts: 2, TopMessage: 10})
	gaps.requestChannel(updates.ChannelGap{ChannelID: 9, LocalPts: 3, RemotePts: 4, TopMessage: 20})
	gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 2, RemotePts: 7, TopMessage: 30})

	pending := gaps.channelSnapshot()
	if len(pending) != 2 {
		t.Fatalf("queued %d channel gaps, want 2 (one per channel)", len(pending))
	}
	if pending[0].ChannelID != 5 || pending[0].TopMessage != 30 {
		t.Fatalf("channel 5 kept top %d, want the latest gap's 30", pending[0].TopMessage)
	}

	// A newer gap for the same channel while the pass is running must stay
	// queued rather than be cleared as handled.
	gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 7, RemotePts: 9, TopMessage: 40})
	gaps.clearChannels(pending)
	left := gaps.channelSnapshot()
	if len(left) != 1 || left[0].TopMessage != 40 {
		t.Fatalf("after clearing, %d gap(s) left with top %v, want the one that arrived during the pass",
			len(left), left)
	}
}

// The outcome the reader hears has to name the phase that finished. A pass that
// refreshed the chat list and then ran out of time on the history did refresh
// the chat list, and calling that a failed refresh is untrue about work that
// happened.
func TestGapPassOutcomeReadsThePhasesNotTheClock(t *testing.T) {
	partial := reloadGap(context.Background(), func(context.Context) error {
		return &gapPassReport{dialogs: true, history: false, channels: true, err: context.DeadlineExceeded}
	})
	if partial != "partial" {
		t.Fatalf("a pass that landed the chat list and ran out of time reported %q, want partial", partial)
	}

	failed := reloadGap(context.Background(), func(context.Context) error {
		return &gapPassReport{dialogs: false, err: errors.New("the chat list could not be read")}
	})
	if failed != "failed" {
		t.Fatalf("a pass that never landed the chat list reported %q, want failed", failed)
	}

	channels := reloadGap(context.Background(), func(context.Context) error {
		return &gapPassReport{dialogs: true, history: true, channels: false, pending: 1, recovered: 40}
	})
	if channels != "partial" {
		t.Fatalf("a pass that recovered the chat list and left a channel gap behind reported %q, want partial", channels)
	}
}

func gapManager(t *testing.T, newestStored int) (*Manager, *historyServer) {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if newestStored > 0 {
		if err := st.UpsertMessage(store.Message{PeerKey: "channel:5", MsgID: newestStored}); err != nil {
			t.Fatalf("seed message: %v", err)
		}
	}
	server := &historyServer{}
	m := &Manager{st: st, hub: NewHub()}
	m.gapHistoryPageFn = server.page
	return m, server
}
