package tg

import (
	"context"
	"errors"
	"log"

	"github.com/gotd/td/tg"
)

// A channel gap is what Telegram answers when a channel's backlog is larger
// than it will return in one difference: it hands back the newest messages and
// a new pts, and everything in between never arrives. By the time the gap is
// reported the pts has already been advanced to the new one, so asking for the
// difference again returns nothing. The channel's history is the only way back
// to those messages.
//
// This is the per-channel half of gap recovery. The chat-list walk beside it is
// not a substitute: that one refreshes twenty chats, one page each, and no
// widening of that window reaches a channel whose gap is older than its newest
// page. The gap carries the channel, the pts range it lost and the top message,
// which is everything this needs.
const (
	// channelGapBudget is the most messages one pass fetches for a single
	// channel. A gap wider than this is left behind and said so, rather than
	// paging a whole channel in the background; the next pass resumes from
	// where this one stopped.
	channelGapBudget = 1000
	// channelGapPage is one history request. Telegram's limit for a history
	// page is 100.
	channelGapPage = 100
)

// gapHistoryPage is one page of a channel's history for the gap refetch, with
// the cursor it left off at. It is a field so a test can drive the paging
// without a connection.
func (m *Manager) gapHistoryPage(ctx context.Context, peerKey string, before, limit int) (MessagePage, error) {
	if m.gapHistoryPageFn != nil {
		return m.gapHistoryPageFn(ctx, peerKey, before, limit)
	}
	return m.HistoryPage(ctx, peerKey, before, limit)
}

// recoverChannelGaps fills what each gap left behind and records what it
// reached on the pass report.
//
// A channel is dropped from the queue only when its walk reached known ground.
// One that errored, ran out of time or stopped at the budget stays queued with
// its cursor, so the next pass carries on: dropping it would leave the messages
// it is missing unasked for until the server happened to report a fresh gap,
// which on a quiet channel can be never.
//
// Every gap gets a line whether it worked or not: which channel, the pts range
// it lost, the top message, how many messages the refetch carried, and whether
// it got back to what this machine already had. A recovery that cannot be seen
// afterwards leaves the next one just as hard to explain as this one was.
func (m *Manager) recoverChannelGaps(ctx context.Context, gaps *gapRecovery, jobs []channelGapJob, rep *gapPassReport) {
	if m.verifyAccount != nil && !m.profileVerified.Load() {
		// Nothing was attempted, so nothing may be reported as recovered.
		rep.channels = false
		rep.pending += len(jobs)
		return
	}
	rep.channels = true
	for _, job := range jobs {
		gap := job.gap
		if ctx.Err() != nil {
			rep.channels = false
			rep.pending++
			log.Printf("uno: channel gap: channel=%d local_pts=%d remote_pts=%d pts_lost=%d top=%d: the pass ran out of time before this channel",
				gap.ChannelID, gap.LocalPts, gap.RemotePts, gap.RemotePts-gap.LocalPts, gap.TopMessage)
			return
		}
		fetched, reached, before, err := m.recoverChannelGap(ctx, job)
		rep.recovered += fetched
		switch {
		case err != nil:
			rep.channels = false
			rep.pending++
			// The gap stays queued with whatever ground this walk covered, so
			// the next pass carries on from there instead of from the top.
			if before > 0 {
				gaps.keepProgress(job, before)
			}
			// The raw error is not printed: it can echo a peer or a message back,
			// and the category is the part that says what happened. The same
			// vocabulary the history diagnostics use.
			code := HistoryFailureCategory(ctx, err)
			log.Printf("uno: channel gap not recovered: channel=%d local_pts=%d remote_pts=%d pts_lost=%d top=%d fetched=%d: %s",
				gap.ChannelID, gap.LocalPts, gap.RemotePts, gap.RemotePts-gap.LocalPts, gap.TopMessage, fetched, code)
		case !reached:
			rep.channels = false
			rep.pending++
			gaps.keepProgress(job, before)
			log.Printf("uno: channel gap partly recovered: channel=%d local_pts=%d remote_pts=%d pts_lost=%d top=%d fetched=%d: stopped at the %d message budget, resuming at %d next pass",
				gap.ChannelID, gap.LocalPts, gap.RemotePts, gap.RemotePts-gap.LocalPts, gap.TopMessage, fetched, channelGapBudget, before)
		default:
			gaps.clearChannel(job)
			log.Printf("uno: channel gap recovered: channel=%d local_pts=%d remote_pts=%d pts_lost=%d top=%d fetched=%d",
				gap.ChannelID, gap.LocalPts, gap.RemotePts, gap.RemotePts-gap.LocalPts, gap.TopMessage, fetched)
		}
	}
}

// recoverChannelGap pages one channel's history from the gap's top message
// down until it reaches a message this machine already has, or the budget runs
// out. fetched counts the messages the pages carried; reached says whether the
// walk got back to known ground, which is what separates a recovery from a
// partial one; nextBefore is where a walk that stopped should resume.
func (m *Manager) recoverChannelGap(ctx context.Context, job channelGapJob) (fetched int, reached bool, nextBefore int, err error) {
	gap := job.gap
	peerKey, ok := PeerKey(&tg.PeerChannel{ChannelID: gap.ChannelID})
	if !ok {
		return 0, false, 0, errors.New("channel gap for a channel that has no peer key")
	}
	if gap.TopMessage <= 0 {
		// Nothing to page from. Not a recovery, and not silently nothing.
		return 0, false, 0, errors.New("channel gap without a top message")
	}
	// The gap carries the channel entities with their access hashes. Caching
	// them first is what lets the history request name the channel when the
	// stored copy is missing or stale, which is the state a gap can arrive in.
	m.absorbEntities(gap.Users, gap.Chats)
	last, haveLast, err := m.st.NewestMessageID(peerKey)
	if err != nil {
		return 0, false, 0, err
	}
	// A job that carries a cursor resumes from it: a walk that stopped at the
	// budget picks up where it stopped rather than at the top message again.
	before := job.before
	if before <= 0 {
		before = gap.TopMessage + 1
	}
	for fetched < channelGapBudget {
		limit := channelGapPage
		if remaining := channelGapBudget - fetched; remaining < limit {
			limit = remaining
		}
		page, err := m.gapHistoryPage(ctx, peerKey, before, limit)
		if err != nil {
			return fetched, false, before, err
		}
		fetched += len(page.Messages)
		// NextBefore is the cursor the server page left off at. Zero means
		// there was nothing older to give: the channel's beginning.
		if page.NextBefore <= 0 {
			return fetched, true, 0, nil
		}
		if haveLast && page.NextBefore <= last {
			return fetched, true, 0, nil
		}
		if page.NextBefore >= before {
			// No progress. Asking again with the same cursor would loop, so
			// this is a stop that has to be reported rather than retried.
			return fetched, false, before, errors.New("history did not move past the same message")
		}
		before = page.NextBefore
	}
	// The budget ran out with ground still to cover: the cursor goes back with
	// the gap so the next pass continues from here.
	return fetched, false, before, nil
}
