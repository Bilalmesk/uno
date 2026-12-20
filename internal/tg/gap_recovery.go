package tg

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"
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
	wake    chan struct{}
}

func newGapRecovery() *gapRecovery {
	return &gapRecovery{wake: make(chan struct{}, 1)}
}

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
	switch {
	case rctx.Err() != nil:
		// The pass ran out of its own time, so how far it got is unknown.
		// That is a failure to report, not a partial success to claim.
		outcome = "failed"
	case err == nil:
		outcome = "refreshed"
	case errors.Is(err, errCatchUpPartial):
		outcome = "partial"
	}
	return outcome
}
