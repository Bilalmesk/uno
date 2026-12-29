package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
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
	t.Cleanup(stages.cancel)
	fixture := &stagedUploadFixture{}
	firstID := stageFixture(t, dir, stages, fixture, tg.SingleRequestUploadLimit+1)

	waiting := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		waiting <- encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
			startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
				return fixture, nil
			})
		}, beginLargeUpload{Peer: "user:7", Name: "second.mp4", Mime: "video/mp4", Size: tg.SingleRequestUploadLimit + 1})
	}()

	// The claim under test is that the second file waits, so the second file has
	// to be waiting before anything is asserted about what it did. Parking it on
	// the slot is that synchronisation point: a sleep here would only say it had
	// not answered yet, and a fast machine could answer an assertion about a
	// goroutine that had not started.
	waitUntilParked(t, stages, waiting)

	select {
	case reply := <-waiting:
		t.Fatalf("the second file was answered while the first held the slot: %d %s", reply.Code, reply.Body)
	default:
	}

	stages.cancel()

	select {
	case reply := <-waiting:
		if reply.Code != http.StatusOK {
			t.Fatalf("the waiting file was answered %d %s once the slot freed", reply.Code, reply.Body)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the waiting file was never answered after the slot freed")
	}

	// The slot must have changed hands: the cancelled file cannot still be the
	// one holding it.
	stages.mu.Lock()
	held := stages.stage
	stages.mu.Unlock()
	if held == nil || held.id == firstID {
		t.Fatalf("the slot still holds the first file after it was cancelled: %v", held)
	}

	// A stage file is unlinked as it is created, so the stage directory is only
	// empty once nothing is staging. Check that after both slots are gone, not
	// while the second file is still opening its own: that window is not a leak,
	// and catching it in the act was the flake.
	stages.cancel()
	noStageFiles(t, dir)
}

// waitUntilParked blocks until the second upload is parked waiting for the slot.
//
// The deadline is thirty seconds on purpose. This is not a race: it is the point
// at which the second file is provably waiting, so the number only has to be
// longer than any real scheduling delay, and it is paid only when the test is
// already failing. The failure names the state rather than the timeout, because
// "never waited" alone sends the next person looking at the clock.
func waitUntilParked(t *testing.T, stages *uploadStages, answered <-chan *httptest.ResponseRecorder) {
	t.Helper()
	const give = 30 * time.Second
	deadline := time.Now().Add(give)
	for {
		stages.mu.Lock()
		parked := stages.freed != nil
		held := stages.stage
		preparing := stages.preparing
		stages.mu.Unlock()
		if parked {
			return
		}
		select {
		case reply := <-answered:
			t.Fatalf("the second file was answered before it ever waited for the slot: %d %s", reply.Code, reply.Body)
		default:
		}
		if time.Now().After(deadline) {
			holder := "nothing"
			if held != nil {
				holder = fmt.Sprintf("stage %s (%q, %d bytes)", held.id, held.name, held.size)
			}
			t.Fatalf("the second file was not waiting for the slot after %s: the slot holds %s, preparing %v, and no reply arrived on the channel",
				give, holder, preparing)
		}
		time.Sleep(time.Millisecond)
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
