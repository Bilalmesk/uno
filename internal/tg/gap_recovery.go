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
	channels map[int64]updates.ChannelGap
	wake     chan struct{}
}

func newGapRecovery() *gapRecovery {
	return &gapRecovery{
		channels: make(map[int64]updates.ChannelGap),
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
	g.channels[gap.ChannelID] = gap
	select {
	case g.wake <- struct{}{}:
	default:
	}
}

// channelSnapshot is the gaps this pass should recover, in a stable order.
// Taking a copy rather than clearing the map means a pass that fails keeps them
// queued for the next one.
func (g *gapRecovery) channelSnapshot() []updates.ChannelGap {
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
	out := make([]updates.ChannelGap, 0, len(ids))
	for _, id := range ids {
		out = append(out, g.channels[id])
	}
	return out
}

// clearChannels drops the gaps a pass handled. A gap that arrived for the same
// channel while the pass was running is a later one and stays queued.
func (g *gapRecovery) clearChannels(handled []updates.ChannelGap) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, gap := range handled {
		if current, ok := g.channels[gap.ChannelID]; ok && current.RemotePts == gap.RemotePts && current.TopMessage == gap.TopMessage {
			delete(g.channels, gap.ChannelID)
		}
	}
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
