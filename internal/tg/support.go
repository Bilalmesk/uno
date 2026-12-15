package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
)

// RecordSupport reduces errors to typed categories without retaining a message.
func (m *Manager) RecordSupport(op diag.Operation, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	m.support.Record(op, supportOutcome(err))
}

func (m *Manager) SupportOperations() diag.Snapshot { return m.support.Snapshot() }

func supportOutcome(err error) diag.Outcome {
	var wait *WaitError
	if err == nil {
		return diag.OK
	}
	switch {
	case errors.Is(err, ErrUploadOffline):
		return diag.Offline
	case errors.Is(err, context.DeadlineExceeded):
		return diag.TimedOut
	case errors.As(err, &wait):
		return diag.RateLimited
	case tgerr.Is(err, "FLOOD", "FLOOD_WAIT"):
		return diag.RateLimited
	case tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID"):
		return diag.ExpiredReference
	}
	if _, ok := tgerr.As(err); ok {
		return diag.Refused
	}
	return diag.Unknown
}
