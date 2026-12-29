package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"uno/internal/tg"
)

// Test actual staging admission, on a disposable temp directory, with a
// dummy grant. No chunk, Telegram network, account or Send call is used.
func TestDot33WaitingLargeStageRetirement(t *testing.T) {
	for _, retire := range []bool{false, true} {
		name := "same-session-slot-release"
		if retire {
			name = "session-retirement"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			stages := &uploadStages{}
			t.Cleanup(stages.cancel)
			size := int64(tg.SingleRequestUploadLimit + 1)
			first := &stagedUploadFixture{}
			stageFixture(t, dir, stages, first, size)
			stages.mu.Lock()
			holder := stages.stage
			oldRevision := stages.revision
			stages.mu.Unlock()

			grant := &stagedUploadFixture{}
			grant.active.Store(true)
			var approvals atomic.Int32
			body, err := json.Marshal(beginLargeUpload{Peer: "user:7", Name: "synthetic-second", Size: size})
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			reply := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/api/large-upload/begin", bytes.NewReader(body)).WithContext(ctx)
			done := make(chan struct{})
			go func() {
				defer close(done)
				startLargeUpload(reply, req, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
					approvals.Add(1)
					return grant, nil
				})
			}()
			// The slot is occupied and there was no earlier waiter. Observe the
			// actual wait channel created under the staging lock before release.
			for {
				stages.mu.Lock()
				parked := stages.freed != nil && stages.stage == holder && stages.revision == oldRevision
				stages.mu.Unlock()
				if parked {
					break
				}
				select {
				case <-done:
					t.Fatal("waiter returned before observing occupied slot")
				case <-ctx.Done():
					t.Fatal("waiter never reached its park channel")
				case <-time.After(time.Millisecond):
				}
			}
			if approvals.Load() != 0 {
				t.Fatal("waiting request authorized before slot was free")
			}
			if retire {
				stages.cancel()
			} else {
				stages.expire(holder)
			}
			select {
			case <-done:
			case <-ctx.Done():
				t.Fatal("parked request not released")
			}
			stages.mu.Lock()
			hasStage := stages.stage != nil
			newRevision := stages.revision
			stages.mu.Unlock()
			t.Logf("retire=%t originalRevision=%d currentRevision=%d authorizeCalls=%d staged=%t status=%d", retire, oldRevision, newRevision, approvals.Load(), hasStage, reply.Code)
			if retire {
				if approvals.Load() != 0 || hasStage || reply.Code != http.StatusConflict {
					t.Fatalf("retired waiting request admitted: approvals=%d staged=%t status=%d", approvals.Load(), hasStage, reply.Code)
				}
			} else if approvals.Load() != 1 || !hasStage || reply.Code != http.StatusOK {
				t.Fatalf("same-session waiter did not proceed: approvals=%d staged=%t status=%d", approvals.Load(), hasStage, reply.Code)
			}
		})
	}
}
