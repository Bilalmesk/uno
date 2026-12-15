package tg

import (
	"context"
	"errors"
	"io/fs"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
)

func (m *Manager) SupportGeneration() uint64 { return m.support.Generation() }

func (m *Manager) RecordSupport(generation uint64, op diag.SupportOperation, bytes int64, elapsed time.Duration, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	var wait *WaitError
	var fileErr *fs.PathError
	outcome := diag.SupportUnknown
	switch {
	case err == nil:
		outcome = diag.SupportOK
	case errors.Is(err, ErrUploadOffline):
		outcome = diag.SupportOffline
	case errors.Is(err, context.DeadlineExceeded):
		outcome = diag.SupportTimeout
	case errors.As(err, &wait), tgerr.Is(err, "FLOOD", "FLOOD_WAIT", "FLOOD_PREMIUM_WAIT", "SLOWMODE_WAIT"):
		outcome = diag.SupportLimited
	case tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID"):
		outcome = diag.SupportReference
	case errors.As(err, &fileErr):
		outcome = diag.SupportLocalIO
	default:
		if _, ok := tgerr.As(err); ok {
			outcome = diag.SupportRefused
		}
	}
	var code int
	var name string
	if rpc, ok := tgerr.As(err); ok && rpc != nil {
		// Only bounded values selected by the collector are retained. Never
		// record wrappers, RPC Message, numeric arguments, or err.Error().
		code, name = rpc.Code, rpc.Type
	}
	m.support.Record(generation, op, outcome, bytes, elapsed, code, name)
}

func (m *Manager) SupportOperations() diag.SupportSnapshot { return m.support.Snapshot() }
