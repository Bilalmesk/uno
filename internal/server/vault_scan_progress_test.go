package server

import (
	"context"
	"encoding/json"
	"fmt"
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

// A scan of a large channel runs for minutes inside the request. The reader has
// to see it moving while it runs, so each page that lands is published as it
// lands, with how much has been read and whether pressing again would continue.
func TestAScanReportsEachPageWhileItRuns(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	// A manager, because the report asks it whether the scan has a saved place;
	// with none the answer is always no and the test would pin that instead.
	s := &Server{st: st, hub: hub, mgr: tg.New(t.TempDir(), config.Config{}, st, hub)}
	events, unsubscribe := hub.Subscribe()
	defer unsubscribe()

	s.vaultScan = func(_ context.Context, peer string, progress func(int)) (int, error) {
		if progress == nil {
			t.Fatal("the route asked for a scan with no way to report")
		}
		// The real scan saves a page's place before it reports the page, which
		// is what lets the report say whether pressing again would continue.
		if err := st.PutKV("vault-scan-cursor:"+peer, "201:0:300"); err != nil {
			t.Fatal(err)
		}
		progress(100)
		progress(200)
		return 200, nil
	}

	rec := httptest.NewRecorder()
	body := strings.NewReader(`{"peer":"channel:7"}`)
	s.handleVaultScan(rec, httptest.NewRequest(http.MethodPost, "/api/vault/scan", body))
	if rec.Code != http.StatusOK {
		t.Fatalf("the scan answered %d: %s", rec.Code, rec.Body)
	}

	var got []map[string]any
	deadline := time.After(5 * time.Second)
	for len(got) < 2 {
		select {
		case ev := <-events:
			if ev.Type != "vault_scan" {
				continue
			}
			data, _ := ev.Data.(map[string]any)
			got = append(got, data)
		case <-deadline:
			t.Fatalf("only %d progress reports arrived: %+v", len(got), got)
		}
	}
	// The event's data is a Go value on this side of the hub, not JSON, so the
	// count arrives as an int and is compared as one.
	for i, want := range []int{100, 200} {
		if got[i]["peer"] != "channel:7" || fmt.Sprint(got[i]["scanned"]) != fmt.Sprint(want) {
			t.Fatalf("report %d = %+v, want peer channel:7 scanned %v", i, got[i], want)
		}
	}
	// The first report already says pressing again would continue, because the
	// page's place is saved before the page is reported.
	if resumable, ok := got[0]["resumable"].(bool); !ok || !resumable {
		t.Fatalf("the report after a saved page did not say it could continue: %v", got[0]["resumable"])
	}

	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["scanned"] != float64(200) {
		t.Fatalf("the finished scan answered %+v", payload)
	}
}

// A scan that has a saved place says so, because that is what makes pressing
// again a continuation instead of a fresh start.
func TestAScanReportSaysWhenPressingAgainContinues(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := &Server{st: st, hub: hub, mgr: tg.New(t.TempDir(), config.Config{}, st, hub)}
	events, unsubscribe := hub.Subscribe()
	defer unsubscribe()
	// A saved place for this channel, the way an unfinished scan leaves one.
	if err := st.PutKV("vault-scan-cursor:channel:8", "201:0:300"); err != nil {
		t.Fatal(err)
	}

	s.vaultScan = func(_ context.Context, peer string, progress func(int)) (int, error) {
		progress(100)
		return 100, context.DeadlineExceeded
	}
	rec := httptest.NewRecorder()
	s.handleVaultScan(rec, httptest.NewRequest(http.MethodPost, "/api/vault/scan", strings.NewReader(`{"peer":"channel:8"}`)))
	select {
	case ev := <-events:
		data, _ := ev.Data.(map[string]any)
		if data["peer"] != "channel:8" || fmt.Sprint(data["scanned"]) != "100" {
			t.Fatalf("the report = %+v", data)
		}
		if resumable, ok := data["resumable"].(bool); !ok || !resumable {
			t.Fatalf("a scan with a saved place reported resumable=%v", data["resumable"])
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no progress report arrived")
	}
}
