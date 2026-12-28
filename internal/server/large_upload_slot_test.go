package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"uno/internal/tg"
)

// Two files dropped in a row is not the person doing anything wrong. One large
// attachment is staged at a time, which is the app's own limit, so the second
// waits for the slot and is answered when it frees instead of being told "Uno
// is busy" - that sentence was the app blaming its own queue on the reader.
func TestLargeUploadSecondFileWaitsForTheSlot(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	fixture := &stagedUploadFixture{}
	stageFixture(t, dir, stages, fixture, tg.SingleRequestUploadLimit+1)

	waiting := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		waiting <- encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
			startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
				return fixture, nil
			})
		}, beginLargeUpload{Peer: "user:7", Name: "second.mp4", Mime: "video/mp4", Size: tg.SingleRequestUploadLimit + 1})
	}()

	select {
	case reply := <-waiting:
		t.Fatalf("the second file was answered while the first held the slot: %d %s", reply.Code, reply.Body)
	case <-time.After(200 * time.Millisecond):
	}

	stages.cancel()
	noStageFiles(t, dir)

	select {
	case reply := <-waiting:
		if reply.Code != http.StatusOK {
			t.Fatalf("the waiting file was answered %d %s once the slot freed", reply.Code, reply.Body)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the waiting file was never answered after the slot freed")
	}
}

// A request that goes away while it is waiting for the slot stages nothing, says
// nothing, and leaves the file that held the slot untouched: there is nobody
// left to tell.
func TestLargeUploadWaitingFileLeavesNothingWhenItGivesUp(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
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
}
