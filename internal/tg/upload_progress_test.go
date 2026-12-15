package tg

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/gotd/td/telegram/uploader"
)

func TestUploadAcknowledgements(t *testing.T) {
	var seen []int64
	tr := &uploadTracker{total: 200, report: func(p UploadProgress) { seen = append(seen, p.Acked) }}
	// The counters are cumulative, even when parallel callbacks arrive late.
	for _, s := range []uploader.ProgressState{
		{Uploaded: 80, Total: 200}, {Uploaded: 70, Total: 200},
		{Uploaded: 130, Total: 201}, {Uploaded: 201, Total: 200},
	} {
		if err := tr.Chunk(t.Context(), s); err != nil {
			t.Fatal(err)
		}
	}
	if tr.acked != 80 {
		t.Fatalf("invalid count accepted: %d", tr.acked)
	}
	// Force the rate-limited window without relying on a worker's speed.
	tr.last = time.Now().Add(time.Hour)
	_ = tr.Chunk(t.Context(), uploader.ProgressState{Uploaded: 120, Total: 200})
	if tr.acked != 120 || len(seen) != 1 {
		t.Fatalf("did not coalesce updates: %v", seen)
	}
	tr.last = time.Time{}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_ = tr.Chunk(ctx, uploader.ProgressState{Uploaded: 180, Total: 200})
	for _, n := range []int64{119, 150, 200, 200} {
		_ = tr.Chunk(t.Context(), uploader.ProgressState{Uploaded: n, Total: 200})
	}
	if !slices.Equal(seen, []int64{80, 150, 200}) {
		t.Fatalf("acknowledgements: %v", seen)
	}
}
