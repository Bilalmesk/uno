package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tgerr"
)

// HistoryFailureCategory describes a failed history refresh without exposing
// Telegram's error text, identifiers, or user content. The caller owns the
// request context and can suppress expected navigation cancellation.
func HistoryFailureCategory(ctx context.Context, err error) string {
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded), errors.Is(err, context.DeadlineExceeded):
		return "deadline"
	case errors.Is(ctx.Err(), context.Canceled), errors.Is(err, context.Canceled):
		return "cancelled"
	case errors.Is(err, errStaleLinkRead), errors.Is(err, ErrHistoryRefillStale):
		return "retired"
	}
	var wait *WaitError
	if errors.As(err, &wait) {
		return "flood_wait"
	}
	if _, ok := tgerr.AsFloodWait(err); ok {
		return "flood_wait"
	}
	return "other"
}
