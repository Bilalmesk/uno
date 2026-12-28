package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/telegram/updates"
)

// A reload that fails must put the gap back with the ground it covered. The bug
// this pins is order, not intent: requestChannel takes a gap, so a job put back
// before its cursor is set returns as a fresh job starting at the top message,
// and the next pass re-fetches a budget of messages it already has. The queue is
// the assertion because the queue is what the next pass reads.
func TestReloadPutsAFailedGapBackWithItsCursor(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 700
	m.gaps = newGapRecovery()
	m.gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700})

	// A page that fails after the first one, so the walk has ground to keep.
	pages := 0
	m.gapHistoryPageFn = func(ctx context.Context, peerKey string, before, limit int) (MessagePage, error) {
		pages++
		if pages > 1 {
			return MessagePage{}, errors.New("synthetic history failure")
		}
		return server.page(ctx, peerKey, before, limit)
	}

	rec, err := m.ReloadHistory(context.Background(), "channel:5")
	if err == nil {
		t.Fatal("a reload whose walk failed reported success")
	}
	if !rec.Ran || rec.Recovered == 0 {
		t.Fatalf("reload reported ran=%v recovered=%d, want the ground it did cover", rec.Ran, rec.Recovered)
	}

	job, ok := m.gaps.pendingChannel(5)
	if !ok {
		t.Fatal("a failed reload dropped the gap instead of putting it back")
	}
	if job.before == 0 {
		t.Fatal("the gap went back without its cursor, so the next pass starts at the top message and re-fetches what it has")
	}
	if job.before != 601 {
		// The first page runs from 701 down to 601, so that is where the walk
		// stopped and where the next pass has to resume.
		t.Fatalf("cursor %d, want 601, the message the first page ended at", job.before)
	}
}

// A reload that finishes the walk clears the gap: nothing is left to recover,
// and a gap left queued would walk the same channel again on the next pass.
func TestReloadClearsTheGapWhenTheWalkReachesKnownGround(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 700
	m.gaps = newGapRecovery()
	m.gaps.requestChannel(updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700})

	rec, err := m.ReloadHistory(context.Background(), "channel:5")
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if !rec.Ran || !rec.Reached {
		t.Fatalf("reload reported ran=%v reached=%v, want a finished walk", rec.Ran, rec.Reached)
	}
	if _, ok := m.gaps.pendingChannel(5); ok {
		t.Fatal("a finished reload left the gap queued")
	}
}
