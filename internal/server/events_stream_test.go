package server

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// The stream's content type has to survive the opening state. It used to be
// sent through writeJSON, which set application/json and Cache-Control:
// no-store after the stream headers were set, so a browser that asked for a
// stream was handed a JSON document and closed the connection - every later
// event went nowhere. This reads the real handler's response and checks what a
// browser checks.
func TestEventStreamKeepsItsContentTypeAndSendsTheState(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cfg, hub := config.Default(), tg.NewHub()
	mgr := tg.New(dir, cfg, st, hub) // Never started: no Telegram connection.
	srv := httptest.NewServer(New(cfg, dir, st, mgr, hub, nil).Handler())
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()

	if got := res.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("the stream answered with content type %q", got)
	}
	if got := res.Header.Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("the stream answered with cache control %q", got)
	}

	// The opening frame is the state event, and its data is the status itself
	// rather than the envelope the hub carries: the page hands the parsed data
	// straight to its handler.
	reader := bufio.NewReader(res.Body)
	var event, data string
	for i := 0; i < 6 && data == ""; i++ {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("reading the opening frame: %v", err)
		}
		line = strings.TrimRight(line, "\r\n")
		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		}
	}
	if event != "state" {
		t.Fatalf("the opening frame was %q, want the state event", event)
	}
	if !strings.Contains(data, `"state"`) || strings.Contains(data, `"data"`) {
		t.Fatalf("the opening frame carried %q, want the status itself", data)
	}
}
