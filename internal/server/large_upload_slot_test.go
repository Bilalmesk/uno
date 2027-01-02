package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"uno/internal/tg"
)

// A waiter must stay in the same staging revision from entry until admission.
// Wait for the actual channel used under the staging mutex, rather than assuming
// that a sleeping goroutine has reached the slot.
func waitLargeStageParked(t *testing.T, stages *uploadStages, done <-chan struct{}) {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(time.Millisecond)
	defer tick.Stop()
	for {
		stages.mu.Lock()
		parked := stages.freed != nil
		stages.mu.Unlock()
		if parked {
			return
		}
		select {
		case <-done:
			t.Fatal("request returned before waiting for the slot")
		case <-deadline.C:
			t.Fatal("request never parked on the staging slot")
		case <-tick.C:
		}
	}
}

func beginWaitingLargeStage(t *testing.T, dir string, stages *uploadStages) (*httptest.ResponseRecorder, *atomic.Int32, <-chan struct{}) {
	t.Helper()
	body, err := json.Marshal(beginLargeUpload{
		Peer: "user:7", Name: "second.mp4", Mime: "video/mp4", Size: tg.SingleRequestUploadLimit + 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", bytes.NewReader(body)).WithContext(ctx)
	grant := &stagedUploadFixture{}
	grant.active.Store(true)
	approvals := &atomic.Int32{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
			approvals.Add(1)
			return grant, nil
		})
	}()
	return w, approvals, done
}

func waitLargeStageReply(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("staging request did not settle")
	}
}

func assertRetiredLargeStage(t *testing.T, reply *httptest.ResponseRecorder, approvals *atomic.Int32) {
	t.Helper()
	var body struct {
		Code    string `json:"code"`
		NotSent bool   `json:"not_sent"`
	}
	if reply.Code != http.StatusConflict || json.Unmarshal(reply.Body.Bytes(), &body) != nil ||
		body.Code != "upload_stage_expired" || !body.NotSent || approvals.Load() != 0 {
		t.Fatalf("retired request: status=%d response=%s authorizeCalls=%d", reply.Code, reply.Body, approvals.Load())
	}
}

// An ordinary expiration releases the slot to a queued attachment. Account
// teardown is a different operation: no old waiter may authorize a new stage.
func TestLargeUploadSecondFileWaitsForTheSlot(t *testing.T) {
	for _, retire := range []bool{false, true} {
		name := "same-session-expiration"
		if retire {
			name = "account-retirement"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			stages := &uploadStages{}
			t.Cleanup(stages.cancel)
			firstID := stageFixture(t, dir, stages, &stagedUploadFixture{}, tg.SingleRequestUploadLimit+1)
			stages.mu.Lock()
			holder := stages.stage
			oldRevision := stages.revision
			stages.mu.Unlock()
			reply, approvals, done := beginWaitingLargeStage(t, dir, stages)
			waitLargeStageParked(t, stages, done)
			if approvals.Load() != 0 {
				t.Fatal("request authorized while the slot was occupied")
			}
			if retire {
				stages.cancel()
			} else {
				stages.expire(holder)
			}
			waitLargeStageReply(t, done)
			stages.mu.Lock()
			current := stages.stage
			newRevision := stages.revision
			stages.mu.Unlock()
			if _, err := holder.file.Stat(); err == nil {
				t.Fatal("retired holder's file remains open")
			}
			if retire {
				assertRetiredLargeStage(t, reply, approvals)
				if current != nil || newRevision == oldRevision {
					t.Fatalf("retired request retained a stage or revision: stage=%v revision=%d", current, newRevision)
				}
				noStageFiles(t, dir)
				// A request actually initiated after retirement is not a stale waiter.
				stageFixture(t, dir, stages, &stagedUploadFixture{}, tg.SingleRequestUploadLimit+1)
			} else if approvals.Load() != 1 || current == nil || current.id == firstID ||
				newRevision != oldRevision || reply.Code != http.StatusOK {
				t.Fatalf("same-session waiter did not proceed: authorizeCalls=%d stage=%v status=%d", approvals.Load(), current, reply.Code)
			}
		})
	}
}

// Retirement must wake waiters even while the holder is authorizing and has
// not created a stage. The holder's existing revision fence still prevents it
// from committing a stage after retirement.
func TestLargeUploadRetiresWaiterWhileHolderPrepares(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	body, _ := json.Marshal(beginLargeUpload{Peer: "user:7", Name: "first.mp4", Size: tg.SingleRequestUploadLimit + 1})
	req := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", bytes.NewReader(body)).WithContext(ctx)
	firstReply := httptest.NewRecorder()
	entered := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	firstDone := make(chan struct{})
	firstGrant := &stagedUploadFixture{}
	firstGrant.active.Store(true)
	go func() {
		defer close(firstDone)
		startLargeUpload(firstReply, req, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
			close(entered)
			<-release
			return firstGrant, nil
		})
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("first preparation never began")
	}
	reply, approvals, done := beginWaitingLargeStage(t, dir, stages)
	waitLargeStageParked(t, stages, done)
	stages.cancel()
	// Do not release the first authorization before the waiting request settles.
	waitLargeStageReply(t, done)
	assertRetiredLargeStage(t, reply, approvals)
	unblock()
	waitLargeStageReply(t, firstDone)
	if firstReply.Code != http.StatusConflict {
		t.Fatalf("retired first preparation committed: %d %s", firstReply.Code, firstReply.Body)
	}
	stages.mu.Lock()
	gotStage := stages.stage
	stages.mu.Unlock()
	if gotStage != nil {
		t.Fatal("retired preparation left a stage")
	}
}

type gatedStageRequestBody struct {
	io.Reader
	started chan struct{}
	once    sync.Once
}

func (g *gatedStageRequestBody) Read(p []byte) (int, error) {
	g.once.Do(func() { close(g.started) })
	return g.Reader.Read(p)
}

// A request entered in the old account before its body was decoded must not
// capture the new revision after a slow or blocked request body is delivered.
func TestLargeUploadRetiresWhileReadingRequest(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	started := make(chan struct{})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	body := &gatedStageRequestBody{Reader: reader, started: started}
	req := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", body).WithContext(ctx)
	reply := httptest.NewRecorder()
	grant := &stagedUploadFixture{}
	grant.active.Store(true)
	approvals := &atomic.Int32{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		startLargeUpload(reply, req, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
			approvals.Add(1)
			return grant, nil
		})
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("request did not begin decoding")
	}
	stages.cancel()
	if err := json.NewEncoder(writer).Encode(beginLargeUpload{Peer: "user:7", Name: "old.mp4", Size: tg.SingleRequestUploadLimit + 1}); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	waitLargeStageReply(t, done)
	assertRetiredLargeStage(t, reply, approvals)
	stages.mu.Lock()
	gotStage := stages.stage
	stages.mu.Unlock()
	if gotStage != nil {
		t.Fatal("retired request created a stage after parsing")
	}
}

// A request that goes away while it is waiting for the slot stages nothing, says
// nothing, and leaves the file that held the slot untouched: there is nobody
// left to tell.
func TestLargeUploadWaitingFileLeavesNothingWhenItGivesUp(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	fixture := &stagedUploadFixture{}
	firstID := stageFixture(t, dir, stages, fixture, tg.SingleRequestUploadLimit+1)

	ctx, cancel := context.WithCancel(context.Background())
	type result struct {
		code int
		body string
	}
	done := make(chan result, 1)
	go func() {
		body, _ := json.Marshal(beginLargeUpload{
			Peer: "user:7", Name: "second.mp4", Mime: "video/mp4", Size: tg.SingleRequestUploadLimit + 1,
		})
		r := httptest.NewRequest(http.MethodPost, "/api/large-upload", bytes.NewReader(body)).WithContext(ctx)
		w := httptest.NewRecorder()
		startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
			return fixture, nil
		})
		done <- result{code: w.Code, body: w.Body.String()}
	}()
	cancel()

	select {
	case got := <-done:
		if got.body != "" {
			t.Fatalf("a request that gave up waiting still answered %d %q", got.code, got.body)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("a request that gave up waiting was never answered")
	}

	stages.mu.Lock()
	held := stages.stage
	stages.mu.Unlock()
	if held == nil || held.id != firstID {
		t.Fatalf("the slot changed hands while a waiting request gave up: stage %v, want the first file %s", held, firstID)
	}
	stages.cancel()
	noStageFiles(t, dir)
}

// A context cancelled before acquiring a free slot must never authorize a file.
func TestLargeUploadCancelledContextNeverAuthorizes(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	body, _ := json.Marshal(beginLargeUpload{Peer: "user:7", Name: "cancelled.mp4", Size: tg.SingleRequestUploadLimit + 1})
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", bytes.NewReader(body)).WithContext(ctx)
	approvals := 0
	grant := &stagedUploadFixture{}
	grant.active.Store(true)
	startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
		approvals++
		return grant, nil
	})
	if approvals != 0 || w.Body.Len() != 0 || stages.stage != nil || stages.preparing {
		t.Fatalf("cancelled request reached a stage or grant: approvals=%d stage=%v response=%s", approvals, stages.stage, w.Body)
	}
}

// The final admission fence is still needed: once a holder has started its
// authorization, an external cancellation can land before the callback returns.
func TestLargeUploadContextCancelledWhileAuthorizingNeverStages(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	body, _ := json.Marshal(beginLargeUpload{Peer: "user:7", Name: "cancelled.mp4", Size: tg.SingleRequestUploadLimit + 1})
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", bytes.NewReader(body)).WithContext(ctx)
	grant := &stagedUploadFixture{}
	grant.active.Store(true)
	startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
		cancel()
		return grant, nil
	})
	if w.Code != http.StatusConflict || stages.stage != nil || stages.preparing {
		t.Fatalf("cancelled preparation created a stage: status=%d stage=%v response=%s", w.Code, stages.stage, w.Body)
	}
	// The old preparation returned its slot rather than blocking a new request.
	stageFixture(t, dir, stages, &stagedUploadFixture{}, tg.SingleRequestUploadLimit+1)
}
