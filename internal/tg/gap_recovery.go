package tg

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/telegram/updates"
)

// gapReason is an allowlist, not text received from Telegram. Reports preserve
// all distinct causes in a burst without publishing account or peer IDs.
type gapReason uint8

const (
	gapGlobal gapReason = 1 << iota
	gapMissingState
	gapChannel
)

func (r gapReason) String() string {
	var names []string
	if r&gapGlobal != 0 {
		names = append(names, "global-gap")
	}
	if r&gapMissingState != 0 {
		names = append(names, "missing-update-state")
	}
	if r&gapChannel != 0 {
		names = append(names, "channel-gap")
	}
	return strings.Join(names, ",")
}

// gapRecovery belongs to one connection. Callbacks may overlap, but only
// its worker reloads. A callback during a reload queues another pass: the
// in-flight snapshot may be older than that gap. Any number of callbacks
// waiting for that next pass share one signal, not one worker per event.
type gapRecovery struct {
	mu      sync.Mutex
	pending gapReason
	// channels keeps the last gap reported for each channel, so a burst still
	// costs one pass and every channel in it is recovered once. The payload is
	// what makes the per-channel refetch possible: the pts range it lost and
	// the top message to page back from.
	channels map[int64]channelGapJob
	wake     chan struct{}
}

// channelGapJob is one channel's queued gap and how far its walk got.
//
// A walk that stops at the message budget keeps its cursor here, so the next
// pass carries on from where this one stopped instead of starting over at the
// top message. Without that, a gap wider than one pass would fetch the same
// thousand messages every pass and never reach the end of it - which is a
// recovery that looks busy and finishes nothing.
type channelGapJob struct {
	gap    updates.ChannelGap
	before int
}

func newGapRecovery() *gapRecovery {
	return &gapRecovery{
		channels: make(map[int64]channelGapJob),
		wake:     make(chan struct{}, 1),
	}
}

// requestChannel queues a channel gap with its payload. A newer gap for the
// same channel replaces an older one: it carries the later pts and top message,
// and the earlier range is inside it.
func (g *gapRecovery) requestChannel(gap updates.ChannelGap) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pending |= gapChannel
	// A gap with the same top message covers the same messages, whatever its
	// pts says, so the walk's progress still means what it meant. A gap whose
	// top has moved is a different range and starts from its own top.
	if job, ok := g.channels[gap.ChannelID]; ok &&
		job.gap.TopMessage == gap.TopMessage {
		job.gap = gap
		g.channels[gap.ChannelID] = job
	} else {
		g.channels[gap.ChannelID] = channelGapJob{gap: gap}
	}
	select {
	case g.wake <- struct{}{}:
	default:
	}
}

// pendingChannel is the queued job for one channel, if there is one.
func (g *gapRecovery) pendingChannel(channelID int64) (channelGapJob, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	job, ok := g.channels[channelID]
	return job, ok
}

// takeChannel removes and returns the queued job for one channel, so a reload
// the reader asked for runs that gap now instead of waiting for the next pass,
// and the pass cannot run it at the same time.
func (g *gapRecovery) takeChannel(channelID int64) (channelGapJob, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	job, ok := g.channels[channelID]
	if ok {
		delete(g.channels, channelID)
	}
	return job, ok
}

// channelSnapshot is the gaps this pass should recover, in a stable order.
// Taking a copy rather than clearing the map means a pass that fails keeps them
// queued for the next one.
func (g *gapRecovery) channelSnapshot() []channelGapJob {
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.channels) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(g.channels))
	for id := range g.channels {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	out := make([]channelGapJob, 0, len(ids))
	for _, id := range ids {
		out = append(out, g.channels[id])
	}
	return out
}

// clearChannel drops one channel's gap once its walk reached known ground.
// Only a finished walk clears: a gap that errored, ran out of time or stopped at
// the budget stays queued, because dropping it would leave the messages it is
// missing unasked for until the server happened to report a fresh gap, which on
// a quiet channel can be never.
func (g *gapRecovery) clearChannel(job channelGapJob) {
	g.mu.Lock()
	defer g.mu.Unlock()
	current, ok := g.channels[job.gap.ChannelID]
	if !ok || current.gap.TopMessage != job.gap.TopMessage {
		return
	}
	delete(g.channels, job.gap.ChannelID)
}

// requeueWithProgress puts a job that was taken out of the queue back, with the
// ground its walk covered. It exists so the two calls cannot be written in the
// wrong order: a job put back without its cursor starts again at the top message
// and re-fetches up to a budget of messages it already has, which looks like a
// recovery and is not one.
func (g *gapRecovery) requeueWithProgress(job channelGapJob, before int) {
	g.requestChannel(job.gap)
	if before > 0 {
		g.keepProgress(job, before)
	}
}

// keepProgress records where a walk stopped so the next pass resumes there.
// A job that was taken out of the queue is not helped by this alone: put it back
// with requeueWithProgress, which is the only way a removed job returns.
func (g *gapRecovery) keepProgress(job channelGapJob, before int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	current, ok := g.channels[job.gap.ChannelID]
	if !ok || current.gap.TopMessage != job.gap.TopMessage {
		return
	}
	current.before = before
	g.channels[job.gap.ChannelID] = current
}

// gapPassReport is what one pass reached, phase by phase. It travels as an
// error because that is the value the reload already returns, and reloadGap
// reads it to name the outcome: a chat list that landed is not a failed
// refresh, and a pass that ran out of time after finishing a phase does not
// undo it.
type gapPassReport struct {
	dialogs   bool // the chat list came back
	history   bool // every chat in the catch-up window landed
	channels  bool // every channel gap this pass carried was recovered
	recovered int  // messages the channel refetches carried
	pending   int  // channel gaps this pass could not finish
	err       error
}

func (r *gapPassReport) Error() string {
	var parts []string
	if !r.dialogs {
		parts = append(parts, "chat list not refreshed")
	}
	if r.dialogs && !r.history {
		parts = append(parts, "history left behind")
	}
	if !r.channels {
		parts = append(parts, fmt.Sprintf("%d channel gaps not recovered", r.pending))
	}
	if len(parts) == 0 {
		return "gap pass finished"
	}
	return "gap pass: " + strings.Join(parts, "; ")
}

func (r *gapPassReport) Unwrap() error { return r.err }

func (g *gapRecovery) request(reason gapReason) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pending |= reason
	select {
	case g.wake <- struct{}{}:
	default:
	}
}

func (g *gapRecovery) take() gapReason {
	g.mu.Lock()
	defer g.mu.Unlock()
	// Clear the signal while holding the same lock used by request. A request
	// arriving after this snapshot will leave its own wake and pending bit.
	select {
	case <-g.wake:
	default:
	}
	batch := g.pending
	g.pending = 0
	return batch
}

func (g *gapRecovery) run(ctx context.Context, reload func(context.Context) error, report func(gapReason, string)) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-g.wake:
		}
		batch := g.take()
		reasons := batch
		for batch != 0 && ctx.Err() == nil {
			outcome := reloadGap(ctx, reload)
			if ctx.Err() != nil {
				return
			}
			batch = g.take()
			if batch == 0 {
				// Only announce once the burst has drained. The most recent
				// pass decides what the reader is told: fully refreshed,
				// refreshed with history left behind, or failed.
				report(reasons, outcome)
			}
			reasons |= batch
		}
	}
}

// reloadGap runs one pass and says what it reached: "refreshed" when the whole
// reload landed, "partial" when the chat list did and the history behind it did
// not, "failed" for anything else. The three are kept apart because the reader
// is told a different thing for each.
func reloadGap(ctx context.Context, reload func(context.Context) error) (outcome string) {
	outcome = "failed"
	defer func() {
		if recover() != nil {
			outcome = "failed"
		}
	}()
	rctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	err := reload(rctx)
	var rep *gapPassReport
	if !errors.As(err, &rep) {
		// A reload that reports nothing structured can still say the chat list
		// is current and the history is not; anything else is a failed pass.
		switch {
		case err == nil:
			outcome = "refreshed"
		case errors.Is(err, errCatchUpPartial):
			outcome = "partial"
		}
		return outcome
	}
	// The phases are read off the report, not off the clock: a pass that ran out
	// of its time after the chat list landed did refresh the chat list, and
	// telling the reader it failed would be saying something untrue about work
	// that did happen.
	switch {
	case rep.err == nil && rep.channels:
		outcome = "refreshed"
	case rep.dialogs:
		outcome = "partial"
	}
	return outcome
}
