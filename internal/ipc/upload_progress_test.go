package ipc

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	"uno/internal/accountset"
	"uno/internal/tg"
)

func TestUploadProgressIsPrivateToNativeRequest(t *testing.T) {
	t.Run("existing small upload", func(t *testing.T) { checkUploadProgress(t, "/api/upload-b64", 9) })
	t.Run("large stage commit", func(t *testing.T) { checkUploadProgress(t, "/api/large-upload/send", tg.MaxLargeUploadSize) })
}

func checkUploadProgress(t *testing.T, path string, total int64) {
	hub := tg.NewHub()
	shared, unsubscribe := hub.Subscribe()
	defer unsubscribe()
	release := make(chan struct{})
	done := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		report := tg.UploadReporterFrom(r.Context())
		if r.URL.Path != path {
			if report != nil {
				t.Error("another request inherited the observer")
			}
			_, _ = io.WriteString(w, "{}")
			return
		}
		if report == nil {
			t.Error("missing upload observer")
			return
		}
		report(tg.UploadProgress{Stage: "uploading", Acked: total / 2, Total: total})
		select {
		case <-done:
			return
		case <-release:
		}
		report(tg.UploadProgress{Stage: "confirming", Acked: total, Total: total})
		select {
		case <-done:
			return
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, `{"error":"unconfirmed"}`)
	})
	router, err := accountset.New(t.TempDir(), func(accountset.Paths) (accountset.Instance, error) {
		return accountset.Instance{Handler: handler, Hub: tg.NewHub(), Start: func(context.Context) {}, Invalidate: func() {}, Retire: func() {}, Close: func() {}}, nil
	}, hub)
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()
	defer close(done)
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	defer inW.Close()
	defer outR.Close()
	go func() { _ = Serve(router, hub, inR, outW); _ = outW.Close() }()
	enc := json.NewEncoder(inW)
	lines := make(chan []byte, 8)
	go func() {
		defer close(lines)
		dec := json.NewDecoder(outR)
		for {
			var line json.RawMessage
			if dec.Decode(&line) != nil {
				return
			}
			lines <- line
		}
	}()
	read := func() []byte {
		t.Helper()
		select {
		case line := <-lines:
			return line
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for pipe")
			return nil
		}
	}
	send := func(r Request) {
		t.Helper()
		if err := enc.Encode(r); err != nil {
			t.Fatal(err)
		}
	}
	send(Request{ID: 1, Path: "/api/accounts/bootstrap"})
	var boot struct {
		Body accountset.Snapshot `json:"body"`
	}
	if json.Unmarshal(read(), &boot) != nil || boot.Body.Scope == "" {
		t.Fatal("no account scope")
	}
	scope := boot.Body.Scope
	upload := Request{ID: 12, Method: "POST", Path: path, Scope: scope, Body: json.RawMessage(`{"request_id":777,"filename":"private.bin","peer":"user:9"}`)}
	send(upload)
	check := func(stage string, n int64) {
		t.Helper()
		line := read()
		var event struct {
			Event string         `json:"event"`
			Scope string         `json:"account_scope"`
			Data  map[string]any `json:"data"`
		}
		if json.Unmarshal(line, &event) != nil || event.Event != "upload_progress" || event.Scope != scope ||
			len(event.Data) != 4 || event.Data["stage"] != stage || event.Data["request_id"] != float64(12) ||
			event.Data["acked"] != float64(n) || event.Data["total"] != float64(total) {
			t.Fatalf("unexpected event: %s", line)
		}
	}
	check("uploading", total/2)
	send(Request{ID: 13, Path: "/api/state", Scope: scope})
	var res Response
	if json.Unmarshal(read(), &res) != nil || res.ID != 13 || res.Status != 200 {
		t.Fatalf("state blocked: %+v", res)
	}
	close(release)
	check("confirming", total)
	send(Request{ID: 14, Path: "/api/accounts/select", Method: "POST", Scope: scope, Body: json.RawMessage(`{"add":true}`)})
	results := map[int64]int{}
	for range 2 {
		var reply Response
		if err := json.Unmarshal(read(), &reply); err != nil {
			t.Fatal(err)
		}
		results[reply.ID] = reply.Status
	}
	if results[12] != 502 || results[14] != 200 {
		t.Fatalf("switch and final replies: %v", results)
	}
	select {
	case <-shared:
		t.Fatal("private upload event leaked to the shared hub")
	default:
	}
}
