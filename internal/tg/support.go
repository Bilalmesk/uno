package tg

import (
	"context"
	"errors"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
)

func (m *Manager) SupportGeneration() uint64 { return m.support.Generation() }

func (m *Manager) RecordSupport(generation uint64, op diag.SupportOperation, peer string, bytes int64, elapsed time.Duration, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	var wait *WaitError
	outcome := diag.SupportUnknown
	switch {
	case err == nil:
		outcome = diag.SupportOK
	case errors.Is(err, ErrUploadOffline):
		outcome = diag.SupportOffline
	case errors.Is(err, context.DeadlineExceeded):
		outcome = diag.SupportTimeout
	case errors.As(err, &wait), tgerr.Is(err, "FLOOD", "FLOOD_WAIT"):
		outcome = diag.SupportLimited
	case tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID"):
		outcome = diag.SupportReference
	default:
		if _, ok := tgerr.As(err); ok {
			outcome = diag.SupportRefused
		}
	}
	errText := ""
	if err != nil {
		errText = err.Error()
	}
	m.support.Record(generation, op, outcome, peer, bytes, elapsed, errText)
}

func (m *Manager) SupportOperations() diag.SupportSnapshot { return m.support.Snapshot() }
