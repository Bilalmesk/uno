package tg

import (
	"context"
	"sync"
	"time"

	"github.com/gotd/td/telegram/uploader"
)

// UploadProgress intentionally omits file, peer and Telegram identifiers.
// Completing the byte transfer does not confirm delivery to the chat.
type UploadProgress struct {
	Stage string `json:"stage"`
	Acked int64  `json:"acked"`
	Total int64  `json:"total"`
}

type uploadReporterKey struct{}
type UploadReporter func(UploadProgress)

// WithUploadReporter binds a best-effort sink to this native request only.
// Standalone HTTP, the shared Hub and diagnostics never get these events.
func WithUploadReporter(ctx context.Context, report UploadReporter) context.Context {
	return context.WithValue(ctx, uploadReporterKey{}, report)
}

func UploadReporterFrom(ctx context.Context) UploadReporter {
	report, _ := ctx.Value(uploadReporterKey{}).(UploadReporter)
	return report
}

type uploadTracker struct {
	mu           sync.Mutex
	report       UploadReporter
	total, acked int64
	last         time.Time
}

// gotd reports cumulative acknowledgements after unlocking its counters;
// parallel parts can call us in the opposite order. Never block on the UI
// or return an error that could change the result of an upload.
func (p *uploadTracker) Chunk(ctx context.Context, state uploader.ProgressState) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ctx.Err() != nil || state.Total != p.total || state.Uploaded <= p.acked || state.Uploaded > p.total {
		return nil
	}
	p.acked = state.Uploaded
	now := time.Now()
	if p.acked != p.total && now.Sub(p.last) < 250*time.Millisecond {
		return nil
	}
	p.last = now
	p.report(UploadProgress{Stage: "uploading", Acked: p.acked, Total: p.total})
	return nil
}
