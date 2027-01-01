package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"uno/internal/accountset"
	"uno/internal/ipc"
	"uno/internal/tg"
)

func TestNativeLargeUploadCancelWorksWithEverySharedSlotBusy(t *testing.T) {
	stages := &uploadStages{}
	defer stages.cancel()
	id := stageFixture(t, t.TempDir(), stages, &stagedUploadFixture{}, tg.SingleRequestUploadLimit+1)
	handle := stages.stage.file
	previewEntered := make(chan struct{}, 8)
	legacyEntered := make(chan struct{}, 1)
	releasePreviews := make(chan struct{})
	cancelEntered := make(chan struct{}, 1)
	releaseCancel := make(chan struct{})
	var count atomic.Int64
	hub := tg.NewHub()
	router, err := accountset.New(t.TempDir(), func(_ accountset.Paths) (accountset.Instance, error) {
		mux := http.NewServeMux()
		mux.HandleFunc("GET /api/media-b64", func(w http.ResponseWriter, _ *http.Request) {
			previewEntered <- struct{}{}
			<-releasePreviews
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		})
		mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, _ *http.Request) {
			legacyEntered <- struct{}{}
			<-releasePreviews
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		})
		mux.HandleFunc("POST /api/large-upload/cancel", func(w http.ResponseWriter, r *http.Request) {
			if count.Add(1) == 2 {
				cancelEntered <- struct{}{}
				select {
				case <-releaseCancel:
				case <-r.Context().Done():
					return
				}
			}
			cancelLargeUpload(w, r, stages)
		})
		return accountset.Instance{Handler: mux, Hub: tg.NewHub(), Start: func(context.Context) {},
			Invalidate: stages.cancel, Retire: func() {}, Close: func() {}}, nil
	}, hub)
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()
	defer close(releasePreviews)
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	defer inW.Close()
	defer outR.Close()
	go func() {
		_ = ipc.Serve(router, hub, inR, outW)
		_ = outW.Close()
	}()
	enc := json.NewEncoder(inW)
	out := make(chan ipc.Response, 16)
	go func() {
		defer close(out)
		dec := json.NewDecoder(outR)
		for {
			var reply ipc.Response
			if dec.Decode(&reply) != nil {
				return
			}
			out <- reply
		}
	}()
	send := func(req ipc.Request) {
		t.Helper()
		if err := enc.Encode(req); err != nil {
			t.Fatal(err)
		}
	}
	read := func(reqID int64) ipc.Response {
		t.Helper()
		select {
		case reply := <-out:
			if reply.ID != reqID {
				t.Fatalf("wrong reply: %+v, want id=%d", reply, reqID)
			}
			return reply
		case <-time.After(3 * time.Second):
			t.Fatalf("waiting for reply %d", reqID)
			return ipc.Response{}
		}
	}
	send(ipc.Request{ID: 1, Path: "/api/accounts/bootstrap"})
	var snap accountset.Snapshot
	if reply := read(1); json.Unmarshal(reply.Body, &snap) != nil || snap.Scope == "" {
		t.Fatalf("no account scope: %+v", reply)
	}
	for i := range 8 {
		send(ipc.Request{ID: int64(i + 2), Path: "/api/media-b64", Method: "GET", Scope: snap.Scope})
	}
	for range 8 {
		select {
		case <-previewEntered:
		case <-time.After(3 * time.Second):
			t.Fatal("shared pipe slots not occupied")
		}
	}
	send(ipc.Request{ID: 10, Path: "/api/upload-b64", Method: "POST", Scope: snap.Scope})
	select {
	case <-legacyEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("native send slot not occupied by the synthetic legacy fixture")
	}
	cancel := func(reqID int64, scope, token string) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"id": token})
		send(ipc.Request{ID: reqID, Path: "/api/large-upload/cancel", Method: "POST", Scope: scope, Body: body})
	}
	cancel(20, "retired-scope", id)
	if reply := read(20); reply.Status != http.StatusConflict || count.Load() != 0 {
		t.Fatalf("retired account reached cleanup: %+v calls=%d", reply, count.Load())
	}
	// Give the handler defer time to retire its slot, just as on the page.
	time.Sleep(20 * time.Millisecond)
	cancel(21, snap.Scope, "a-different-attachment")
	if reply := read(21); reply.Status != http.StatusOK || count.Load() != 1 {
		t.Fatalf("unknown stage was not an idempotent no-op: %+v", reply)
	}
	if _, err := handle.Stat(); err != nil {
		t.Fatalf("unknown token closed another stage: %v", err)
	}
	time.Sleep(20 * time.Millisecond)
	cancel(22, snap.Scope, id)
	select {
	case <-cancelEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("explicit local Cancel never reached its handler with previews pending")
	}
	cancel(23, snap.Scope, id)
	if reply := read(23); reply.Status != http.StatusServiceUnavailable || !json.Valid(reply.Body) {
		t.Fatalf("concurrent cancellation exceeded the single lane: %+v", reply)
	} else {
		var retry struct{ Code string }
		if json.Unmarshal(reply.Body, &retry) != nil || retry.Code != "upload_cancel_busy" {
			t.Fatalf("retry was not identified as local cleanup: %s", reply.Body)
		}
	}
	close(releaseCancel)
	if reply := read(22); reply.Status != http.StatusOK || string(reply.Body) != `{"ok":true}` {
		t.Fatalf("valid stage wasn't acknowledged: %+v", reply)
	}
	time.Sleep(20 * time.Millisecond)
	cancel(24, snap.Scope, id)
	if reply := read(24); reply.Status != http.StatusOK || count.Load() != 3 {
		t.Fatalf("duplicate cancel was not acknowledged: %+v calls=%d", reply, count.Load())
	}
	// Stat can return a raw invalid-handle error on Windows. Seek goes
	// through the file descriptor's closed check on all platforms.
	if _, err := handle.Seek(0, io.SeekCurrent); !errors.Is(err, os.ErrClosed) {
		t.Fatalf("local cancel did not close the correct file: %v", err)
	}
}

func TestCancelDoesNotAcknowledgeDiscardWhileFinalSendRuns(t *testing.T) {
	stages := &uploadStages{}
	defer stages.cancel()
	id := stageFixture(t, t.TempDir(), stages, &stagedUploadFixture{}, tg.SingleRequestUploadLimit+1)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	stage := stages.stage
	stage.sending = stop
	reply := encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
		cancelLargeUpload(w, r, stages)
	}, map[string]string{"id": id})
	if reply.Code != http.StatusOK || reply.Body.String() != "{\"in_progress\":true,\"ok\":false}\n" || ctx.Err() != nil || stages.stage != stage {
		t.Fatalf("discard lied about or changed an outstanding send: %d %s", reply.Code, reply.Body)
	}
	// A synthetic sender gives the stage back to its normal owner.
	stage.sending = nil
}
