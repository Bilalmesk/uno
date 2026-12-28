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

	fetched, reached, _, err := m.recoverChannelGap(context.Background(), channelGapJob{
		gap: updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700},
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
// background, and it is not a reason to give up either. The walk stops, says
// how far it got, and hands back the cursor it stopped at - and the next pass
// starts there rather than at the top message, or it would fetch the same
// thousand messages forever and never finish.
func TestChannelGapStopsAtTheBudgetAndResumes(t *testing.T) {
	m, server := gapManager(t, 0)
	server.top = 100000
	job := channelGapJob{gap: updates.ChannelGap{
		ChannelID: 5, LocalPts: 100, RemotePts: 999999, TopMessage: 100000,
	}}

	fetched, reached, resume, err := m.recoverChannelGap(context.Background(), job)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if reached {
		t.Fatal("a walk that ran out of budget reported itself complete")
	}
	if fetched != channelGapBudget {
		t.Fatalf("fetched %d messages, want the %d budget", fetched, channelGapBudget)
	}
	if resume != 100001-channelGapBudget {
		t.Fatalf("resume cursor %d, want %d: ten pages from 100001 cover 100000 down to 99001",
			resume, 100001-channelGapBudget)
	}

	// The next pass carries the cursor and continues below it.
	job.before = resume
	server.calls = nil
	if _, _, _, err := m.recoverChannelGap(context.Background(), job); err != nil {
		t.Fatalf("resumed recover: %v", err)
	}
	if len(server.calls) == 0 || server.calls[0] != resume {
		t.Fatalf("resumed walk asked from %v, want the first request at %d", server.calls, resume)
	}
}

// The end of a channel's history is not a failure: there is nothing older to
// ask for, and the walk is done.
func TestChannelGapAtTheBeginningIsComplete(t *testing.T) {
	m, server := gapManager(t, 0)
	server.top = 3

	fetched, reached, _, err := m.recoverChannelGap(context.Background(), channelGapJob{
		gap: updates.ChannelGap{ChannelID: 5, LocalPts: 1, RemotePts: 4, TopMessage: 3},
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
	if pending[0].gap.ChannelID != 5 || pending[0].gap.TopMessage != 30 {
		t.Fatalf("channel 5 kept top %d, want the latest gap's 30", pending[0].gap.TopMessage)
	}

	// A gap that arrives for the same range while a walk is under way keeps the
	// progress that walk made, even when its pts moved: the top message is what
	// decides the range, and a later pts with the same top carries no new
	// messages above it.
	first := pending[0]
	gaps.keepProgress(first, 400)
	gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 7, RemotePts: 9, TopMessage: 30})
	kept := gaps.channelSnapshot()
	if kept[0].before != 400 {
		t.Fatalf("progress reset to %d by a duplicate gap for the same range, want 400", kept[0].before)
	}

	// A gap whose top has moved is a different range: the walk starts from the
	// new top rather than from a cursor that would skip the messages above it.
	gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 9, RemotePts: 12, TopMessage: 44})
	moved := gaps.channelSnapshot()
	if moved[0].before != 0 {
		t.Fatalf("a gap with a new top kept the old cursor %d, want a walk from the new top", moved[0].before)
	}

	// Clearing is per channel and only for a finished walk: the other channel's
	// gap is still queued. It is the job the walk actually finished that clears,
	// which is the one carrying the top the walk covered.
	gaps.clearChannel(moved[0])
	left := gaps.channelSnapshot()
	if len(left) != 1 || left[0].gap.ChannelID != 9 {
		t.Fatalf("after clearing channel 5, %d gap(s) left, want only channel 9", len(left))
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

// An unverified account attempts nothing, so the pass may not report a channel
// gap recovered. This is the same fault the whole thread is about: saying a
// thing was done when it was not.
func TestChannelGapsAreNotReportedRecoveredWhenNothingRan(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 700
	m.verifyAccount = func(int64) error { return nil } // not marked verified

	rep := &gapPassReport{channels: true}
	m.recoverChannelGaps(context.Background(), newGapRecovery(), []channelGapJob{{
		gap: updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700},
	}}, rep)
	if rep.channels {
		t.Fatal("a pass that ran nothing reported every channel gap recovered")
	}
	if rep.pending != 1 {
		t.Fatalf("pending = %d, want the 1 gap that was not attempted", rep.pending)
	}
	if len(server.calls) != 0 {
		t.Fatalf("an unverified account asked for %d page(s)", len(server.calls))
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
