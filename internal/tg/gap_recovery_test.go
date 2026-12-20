package tg

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func awaitGap[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case got := <-ch:
		return got
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for gap recovery")
		var zero T
		return zero
	}
}

func TestGapRecoveryCoalescesAndRunsOnePendingPass(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	gaps := newGapRecovery()
	calls := make(chan struct{}, 4)
	release := make(chan error, 2)
	type report struct {
		reasons gapReason
		outcome string
	}
	reports := make(chan report, 4)
	exited := make(chan struct{})
	go func() {
		defer close(exited)
		gaps.run(ctx, func(ctx context.Context) error {
			calls <- struct{}{}
			select {
			case err := <-release:
				return err
			case <-ctx.Done():
				return ctx.Err()
			}
		}, func(r gapReason, outcome string) {
			reports <- report{r, outcome}
		})
	}()
	gaps.request(gapGlobal)
	awaitGap(t, calls)

	var hits sync.WaitGroup
	for range 32 {
		hits.Go(func() { gaps.request(gapChannel) })
	}
	gaps.request(gapMissingState)
	hits.Wait()
	select {
	case <-calls:
		t.Fatal("fallbacks overlapped")
	case <-reports:
		t.Fatal("reported before the first pass finished")
	default:
	}

	release <- nil
	awaitGap(t, calls)
	select {
	case <-reports:
		t.Fatal("reported before the pending pass finished")
	default:
	}
	release <- errors.New("second pass failed")
	got := awaitGap(t, reports)
	if got.outcome != "failed" || got.reasons != gapGlobal|gapChannel|gapMissingState {
		t.Fatalf("report = %+v, want final failure with all coalesced reasons", got)
	}

	cancel()
	awaitGap(t, exited)
	select {
	case <-calls:
		t.Fatal("one burst started more than one pending pass")
	case <-reports:
		t.Fatal("one burst published more than one result")
	default:
	}
}

func TestGapRecoveryDropsPendingPassAndResultOnCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	gaps := newGapRecovery()
	calls := make(chan struct{}, 2)
	reports := make(chan struct{}, 2)
	exited := make(chan struct{})
	go func() {
		defer close(exited)
		gaps.run(ctx, func(ctx context.Context) error {
			calls <- struct{}{}
			<-ctx.Done()
			return nil // Even an old refresh that returns success is retired.
		}, func(gapReason, string) { reports <- struct{}{} })
	}()
	gaps.request(gapGlobal)
	awaitGap(t, calls)
	gaps.request(gapChannel)
	cancel()
	awaitGap(t, exited)
	select {
	case <-calls:
		t.Fatal("retired connection ran its pending pass")
	case <-reports:
		t.Fatal("retired connection reported a result")
	default:
	}
}
