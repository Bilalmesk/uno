package ipc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"uno/internal/tg"
)

func TestClosedNativePipeCancelsInFlightUploadBeforeWaiting(t *testing.T) {
	broken := errors.New("synthetic native pipe failure")
	for _, test := range []struct {
		name, path string
		end        error
	}{
		{"send EOF", "/api/large-upload/send", nil},
		{"send broken pipe", "/api/large-upload/send", broken},
		{"cancel EOF", "/api/large-upload/cancel", nil},
		{"cancel broken pipe", "/api/large-upload/cancel", broken},
	} {
		t.Run(test.name, func(t *testing.T) {
			read, write := io.Pipe()
			defer read.Close()
			defer write.Close()
			entered, release := make(chan struct{}), make(chan struct{})
			released := false
			defer func() {
				if !released {
					close(release)
				}
			}()
			cancelled, finished := make(chan error, 1), make(chan error, 1)
			handler := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				close(entered)
				<-r.Context().Done()
				cancelled <- r.Context().Err()
				<-release
			})
			go func() { finished <- Serve(handler, tg.NewHub(), read, io.Discard) }()
			err := json.NewEncoder(write).Encode(Request{ID: 12, Path: test.path, Method: "POST", Scope: "test"})
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("upload didn't enter the handler")
			}
			if err := write.CloseWithError(test.end); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-cancelled:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("unexpected end of scoped request: %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("pipe exit waited without cancelling the in-flight upload")
			}
			select {
			case err := <-finished:
				t.Fatalf("IPC returned before its handler unwound: %v", err)
			default:
			}
			close(release)
			released = true
			select {
			case err := <-finished:
				if !errors.Is(err, test.end) {
					t.Fatalf("read failure changed: %v want %v", err, test.end)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("pipe did not finish after the handler unwound")
			}
		})
	}
}

func TestFiniteOrdinaryRequestRetainsItsResultAfterEOF(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			http.Error(w, "ordinary request was cancelled", http.StatusConflict)
		case <-time.After(30 * time.Millisecond):
			_, _ = io.WriteString(w, `{"available":true}`)
		}
	})
	var out bytes.Buffer
	if err := Serve(h, tg.NewHub(), strings.NewReader(`{"id":9,"path":"/api/state"}`), &out); err != nil {
		t.Fatal(err)
	}
	var reply Response
	if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply.ID != 9 || reply.Status != http.StatusOK ||
		string(reply.Body) != `{"available":true}` {
		t.Fatalf("finite reply changed: %s (%v)", out.Bytes(), err)
	}
}

func TestAttachmentPipeAcceptsOnlyCanonicalStagePaths(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "{}")
	})
	for id, route := range []string{"/api/%6carge-upload/send", "/api/large-upload/send?x=test", "/api/large-upload/send"} {
		in, out := start(t, h)
		if err := json.NewEncoder(in).Encode(Request{ID: int64(id + 1), Path: route, Method: http.MethodPost, Scope: "test"}); err != nil {
			t.Fatal(err)
		}
		want := 400
		if id == 2 {
			want = 200
		}
		if got := out.wait(t, 1)[0]; got.ID != int64(id+1) || got.Status != want {
			t.Fatalf("unexpected staged response for %q: %+v", route, got)
		}
		_ = in.Close()
	}
}
