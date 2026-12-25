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

	"uno/internal/diag"
	"uno/internal/nativeexport"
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
		diag.LogError("uno: could not requeue interrupted downloads", err)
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
			diag.LogError("uno: could not read the download queue", err)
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
	q.runDownload(ctx, dl, q.m.DownloadAttachment)
}

type vaultDownloadFunc func(context.Context, store.Download, func(int64, int64)) (vaultDownloadResult, error)

func (q *Queue) runDownload(ctx context.Context, dl store.Download, fetch vaultDownloadFunc) {
	scope := q.m.vaultScope()
	if ctx.Err() != nil || !q.m.st.DownloadRunCurrent(dl) {
		return
	}
	started := time.Now()
	result, err := fetch(ctx, dl, func(done, total int64) {
		_ = q.m.vaultScanCommit(scope, func() error {
			if ctx.Err() == nil && q.m.st.DownloadRunCurrent(dl) {
				q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
					"id": dl.ID, "media_id": dl.MediaID, "variant": dl.Variant,
					"state": store.DownloadRunning, "done": done, "total": total,
				}})
			}
			return nil
		})
	})
	// A pause or removal still owes Telegram the same account's flood wait.
	// A retired login must never charge its replacement for that wait.
	commitErr := q.m.vaultScanCommit(scope, func() error {
		if ctx.Err() == nil {
			q.finishDownload(dl, started, result, err)
		}
		return nil
	})
	if commitErr != nil {
		q.releaseInterruptedDownload(dl, scope)
	}
}

// errDownloadInterrupted is what a person reads on a file that a restart put
// back in the queue. It is a sentence, not a state name.
const errDownloadInterrupted = "the connection restarted, so this file went back in the queue"

// releaseInterruptedDownload hands back exactly the claim whose outcome could
// not be recorded because the account boundary moved while it ran. A sign-out
// wipes the rows and the wipe decides their fate; a stop and restart of the
// same profile leaves them, and without this the row stays running for ever
// with no worker and nothing that claims it. The store's conditional update is
// the authorization, so a Pause, a removal, or a newer claim keeps the row.
func (q *Queue) releaseInterruptedDownload(dl store.Download, scope vaultScanScope) {
	m := q.m
	m.mu.Lock()
	// The reconnect builds a fresh Self for the same account, so identity is the
	// account id, not the pointer. A different account is a different owner.
	sameProfile := m.self != nil && scope.self != nil && m.self.ID == scope.self.ID && m.logoutCleanup == 0
	m.mu.Unlock()
	if !sameProfile {
		return
	}
	changed, err := m.st.AbandonDownloadRun(dl, errDownloadInterrupted)
	if err != nil {
		diag.LogError("uno: could not put an interrupted download back in the queue", err)
		return
	}
	if !changed {
		return
	}
	m.hub.Publish(Event{Type: "download", Data: map[string]any{
		"id": dl.ID, "media_id": dl.MediaID, "variant": dl.Variant,
		"state": store.DownloadQueued, "reason": errDownloadInterrupted,
	}})
}

func (q *Queue) finishDownload(dl store.Download, started time.Time, result vaultDownloadResult, err error) {
	if err == nil {
		final := strings.TrimSuffix(dl.Path, ".part")
		var changed bool
		changed, err = q.m.st.FinishDownloadRun(dl, store.DownloadDone, "", 0, func() error {
			if result.AlreadyPublished {
				existing, err := os.Lstat(final)
				if err != nil || !existing.Mode().IsRegular() || result.File == nil ||
					!os.SameFile(existing, result.File) || existing.Size() != result.Bytes {
					return errVaultDestination
				}
				return nil
			}
			return publishVaultFile(dl.Path, final, result.File)
		})
		if err == nil {
			if changed {
				removeVaultPartLink(dl.Path, final, result.File)
				q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
					"id": dl.ID, "media_id": dl.MediaID, "variant": dl.Variant,
					"state": store.DownloadDone, "path": final,
				}})
				log.Printf("uno: download finished in %s", time.Since(started).Round(time.Second))
			}
			return // a paused, removed or replaced claim must not rename or publish.
		}
	}
	if errors.Is(err, store.ErrDownloadRunStale) {
		return
	}

	// A throttle keeps the existing shared wait even if an explicit Pause
	// wins the state transition for this row.
	wait, isFlood := tgerr.AsFloodWait(err)
	var explainedWait *WaitError
	if !isFlood && errors.As(err, &explainedWait) {
		wait, isFlood = explainedWait.D, explainedWait.D > 0
	}
	if isFlood {
		q.m.gate.Note(wait, "flood wait")
		until, _ := q.m.gate.Until()
		_ = q.m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
		q.failDownload(dl, "Telegram is rate limiting downloads, retrying", until.Unix())
		return
	}
	var retryAt int64
	idx := max(0, dl.Attempts-1)
	if !errors.Is(err, errVaultPartial) && !errors.Is(err, errVaultDestination) &&
		!errors.Is(err, errVaultSourceUnavailable) && !errors.Is(err, errVaultSourceProtected) && idx < len(downloadRetryBackoff) {
		retryAt = time.Now().Add(downloadRetryBackoff[idx]).Unix()
	}
	q.failDownload(dl, messageOf(err), retryAt)
}

func (q *Queue) failDownload(dl store.Download, reason string, retryAt int64) {
	changed, err := q.m.st.FinishDownloadRun(dl, store.DownloadFailed, reason, retryAt, nil)
	if err != nil {
		diag.LogError("uno: could not record the download outcome", err)
	}
	if changed {
		q.m.hub.Publish(Event{Type: "download", Data: map[string]any{
			"id": dl.ID, "state": store.DownloadFailed, "retry_at": retryAt, "reason": reason,
		}})
	}
}

// Use the platform's existing same-directory, no-replace publication.
// If the platform cannot publish without replacing, keep the partial. An
// already-linked name for exactly this file is safe to recognize on retry.
func publishVaultFile(part, final string, verified os.FileInfo) error {
	actual, err := os.Lstat(part)
	if err != nil || part == final || !actual.Mode().IsRegular() || verified == nil || !os.SameFile(actual, verified) || actual.Size() != verified.Size() {
		return errVaultPartial
	}
	if err := nativeexport.PublishStagedFile(part, final); err != nil {
		existing, statErr := os.Lstat(final)
		if statErr != nil || !existing.Mode().IsRegular() || !os.SameFile(existing, verified) {
			return errVaultDestination
		}
	}
	return nil
}

func removeVaultPartLink(part, final string, verified os.FileInfo) {
	src, srcErr := os.Lstat(part)
	dst, dstErr := os.Lstat(final)
	if srcErr == nil && dstErr == nil && src.Mode().IsRegular() && dst.Mode().IsRegular() &&
		os.SameFile(src, verified) && os.SameFile(dst, verified) {
		_ = os.Remove(part) // the exact complete file remains available at final.
	}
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
