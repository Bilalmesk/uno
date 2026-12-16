package tg

import (
	"context"
	"errors"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Retry ladder for a file that failed for a reason that is not a throttle.
// Short enough that a person sees the retry, long enough not to hammer.
var downloadRetryBackoff = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second}

// floodKey is where the shared pause is kept, so a relaunch during a throttle
// does not start hammering again.
const floodKey = "download.flood_until"

// Queue works through the download queue: it claims the next file, fetches it
// with resume, and records what happened.
//
// One file at a time, deliberately. Parallelism lives inside a file (several
// streams over its parts), not across files, because Telegram throttles the
// account rather than the socket and a queue of half-finished files is worse
// for the person than one finished file at a time.
type Queue struct {
	m *Manager
}

// NewQueue builds a queue runner and puts back any pause that was in force when
// the app last closed.
func NewQueue(m *Manager) *Queue {
	q := &Queue{m: m}
	// A file that was running when the app closed or crashed has no worker
	// any more. Put it back in the queue before the loop starts, or it stays
	// "running" for ever and is never picked up again.
	if _, err := m.st.RequeueRunning(); err != nil {
		log.Printf("uno: could not requeue interrupted downloads: %v", err)
	}
	// One pause for every bulk request, put back if the app closed mid-throttle.
	if raw, ok := m.st.GetKV(floodKey); ok {
		if until, err := strconv.ParseInt(raw, 10, 64); err == nil && until > 0 {
			t := time.Unix(until, 0)
			if time.Until(t) > 0 {
				m.gate.Restore(t, "flood wait from an earlier run")
			}
		}
	}
	return q
}

// Run works the queue until the context is cancelled.
func (q *Queue) Run(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if !q.m.gate.Wait(func() bool { return ctx.Err() != nil }) {
			return
		}
		if q.m.Status().State != StateReady || q.m.connectedClient() == nil {
			// Nothing verified to download with yet. Claiming now would only mark a file
			// running that cannot start.
			continue
		}
		dl, ok, err := q.m.st.ClaimNextDownload(time.Now().Unix())
		if err != nil {
			log.Printf("uno: could not read the download queue: %v", err)
			continue
		}
		if !ok {
			continue
		}
		q.run(ctx, dl)
	}
}

// run fetches one claimed file and records the outcome.
func (q *Queue) run(ctx context.Context, dl store.Download) {
	started := time.Now()
	_, err := q.m.DownloadAttachment(ctx, dl, func(done, total int64) {
		q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
			"id": dl.ID, "media_id": dl.MediaID, "variant": dl.Variant,
			"state": store.DownloadRunning, "done": done, "total": total,
		}})
	})
	if err == nil {
		final := strings.TrimSuffix(dl.Path, ".part")
		if final != dl.Path {
			if rerr := os.Rename(dl.Path, final); rerr != nil {
				log.Printf("uno: a finished download could not be renamed into place")
			}
		}
		_ = q.m.st.SetDownloadState(dl.ID, store.DownloadDone, "", 0)
		q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
			"id": dl.ID, "media_id": dl.MediaID, "variant": dl.Variant,
			"state": store.DownloadDone, "path": final,
		}})
		log.Printf("uno: download finished in %s", time.Since(started).Round(time.Second))
		return
	}

	// A throttle is not a failure of the file: every stream waits, the pause is
	// written down, and the file comes back when it expires.
	if wait, isFlood := tgerr.AsFloodWait(err); isFlood {
		q.m.gate.Note(wait, "flood wait")
		until, _ := q.m.gate.Until()
		_ = q.m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
		_ = q.m.st.SetDownloadState(dl.ID, store.DownloadFailed, "Telegram is rate limiting downloads, retrying", until.Unix())
		q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
			"id": dl.ID, "state": store.DownloadFailed, "retry_at": until.Unix(),
			"reason": "Telegram is rate limiting downloads",
		}})
		return
	}

	// Everything else climbs a short ladder, and stops at the top rather than
	// retrying for ever.
	attempt := dl.Attempts
	if attempt < 1 {
		attempt = 1
	}
	idx := attempt - 1
	if idx >= len(downloadRetryBackoff) {
		_ = q.m.st.SetDownloadState(dl.ID, store.DownloadFailed, messageOf(err), 0)
		q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
			"id": dl.ID, "state": store.DownloadFailed, "reason": messageOf(err),
		}})
		return
	}
	retryAt := time.Now().Add(downloadRetryBackoff[idx]).Unix()
	_ = q.m.st.SetDownloadState(dl.ID, store.DownloadFailed, messageOf(err), retryAt)
	q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
		"id": dl.ID, "state": store.DownloadFailed, "retry_at": retryAt, "reason": messageOf(err),
	}})
}

// messageOf is the sentence a person sees. An internal error string with a file
// path in it is not that sentence, so the common cases are named and anything
// else is described plainly.
func messageOf(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.Canceled):
		return "the download was stopped"
	}
	msg := err.Error()
	if strings.Contains(msg, "not connected") {
		return "Uno is not connected to Telegram"
	}
	if len(msg) > 160 {
		msg = msg[:160]
	}
	return msg
}

// connectedClient is the live client, or nil before a session exists.
func (m *Manager) connectedClient() *telegram.Client {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.client
}
