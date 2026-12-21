package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
	"uno/internal/tg"
)

// The directory search log is served unchanged by the diagnostics screen and
// copied off the machine by anyone who ticks the private-log box, so it names
// the failure category and nothing a person typed. These cases carry markers in
// both the query and the upstream error and fail if either reaches the file,
// the /api/log output, or the HTTP response.
func TestPublicSearchFailureKeepsQueryAndRawErrorOutOfDiagnostics(t *testing.T) {
	const query = "DUMMY_QUERY_DIRECTORY_806"
	const usernameQuery = "@DUMMY_DIRECTORY_807"
	const upstream = "DUMMY_UPSTREAM_DIRECTORY_329"
	cases := []struct {
		name, code string
		err        error
		status     int
		wait       float64
		query      string
		username   bool
	}{
		{"refused", tg.SearchRefused, errors.New(upstream), http.StatusBadGateway, 0, query, false},
		{"known wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, &tg.WaitError{D: 1250 * time.Millisecond}), http.StatusTooManyRequests, 2, query, false},
		{"raw known wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, tgerr.New(420, "FLOOD_WAIT_30")), http.StatusTooManyRequests, 30, query, false},
		{"unknown wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, &tg.WaitError{}), http.StatusTooManyRequests, 0, query, false},
		// A name typed with an @ takes the other lookup path, and the log has to
		// say so without saying the name.
		{"username", tg.SearchRefused, errors.New(upstream), http.StatusBadGateway, 0, usernameQuery, true},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			file, err := os.Create(filepath.Join(dir, "uno.log"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { file.Close() })
			original := log.Writer()
			log.SetOutput(file)
			t.Cleanup(func() { log.SetOutput(original) })
			w := httptest.NewRecorder()
			servePublicSearch(w, httptest.NewRequest(http.MethodGet, "/api/search/public?q="+url.QueryEscape(tt.query), nil),
				func(_ context.Context, got string) (tg.PublicSearch, error) {
					if got != tt.query {
						t.Fatalf("search did not receive the synthetic query: %q", got)
					}
					return tg.PublicSearch{}, tt.err
				})
			if w.Code != tt.status {
				t.Fatalf("status %d, want %d: %s", w.Code, tt.status, w.Body)
			}
			var body map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["code"] != tt.code {
				t.Fatalf("unsafe or missing response category: %s (%v)", w.Body, err)
			}
			if x, present := body["retry_after"]; present != (tt.wait > 0) || present && x != tt.wait {
				t.Fatalf("unexpected retry response: %s", w.Body)
			}
			raw, err := os.ReadFile(file.Name())
			if err != nil {
				t.Fatal(err)
			}
			diagnostics := httptest.NewRecorder()
			(&Server{dir: dir}).handleLog(diagnostics, httptest.NewRequest(http.MethodGet, "/api/log", nil))
			if diagnostics.Code != http.StatusOK || !strings.Contains(string(raw), "code="+tt.code) ||
				!strings.Contains(diagnostics.Body.String(), "code="+tt.code) {
				t.Fatalf("sanitized category missing from logged diagnostics: %s", diagnostics.Body)
			}
			// The two facts that make the category readable, without the words.
			for _, want := range []string{
				fmt.Sprintf("query_len=%d", len([]rune(tt.query))),
				fmt.Sprintf("username_like=%t", tt.username),
			} {
				if !strings.Contains(string(raw), want) {
					t.Fatalf("log is missing %q: %s", want, raw)
				}
				if !strings.Contains(diagnostics.Body.String(), want) {
					t.Fatalf("/api/log is missing %q: %s", want, diagnostics.Body)
				}
			}
			// And nothing below debug carries the raw error at all.
			if strings.Contains(string(raw), "err=") {
				t.Fatalf("the default log carries the raw error: %s", raw)
			}
			for _, got := range []string{w.Body.String(), string(raw), diagnostics.Body.String()} {
				if strings.Contains(got, tt.query) || strings.Contains(got, upstream) {
					t.Fatal("synthetic directory query or upstream error leaked")
				}
			}
		})
	}
}

// The one exception: a person who has already turned the log level to debug
// asked for the text, and a failure that cannot be reproduced is the case where
// it is needed. The page is still given the category alone.
func TestPublicSearchRawErrorAppearsOnlyAtDebugLevel(t *testing.T) {
	const upstream = "DUMMY_UPSTREAM_DIRECTORY_329"
	dir := t.TempDir()
	file, err := os.Create(filepath.Join(dir, "uno.log"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { file.Close() })
	original := log.Writer()
	log.SetOutput(file)
	t.Cleanup(func() { log.SetOutput(original) })
	before := diag.Current()
	diag.SetLevel(diag.LevelDebug)
	t.Cleanup(func() { diag.SetLevel(before) })
	w := httptest.NewRecorder()
	servePublicSearch(w, httptest.NewRequest(http.MethodGet, "/api/search/public?q=DUMMY_QUERY_DIRECTORY_806", nil),
		func(context.Context, string) (tg.PublicSearch, error) {
			return tg.PublicSearch{}, fmt.Errorf("%s: %w", upstream, tgerr.New(420, "FLOOD_WAIT_30"))
		})
	raw, err := os.ReadFile(file.Name())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), upstream) || !strings.Contains(string(raw), "err=") {
		t.Fatalf("debug level did not write the raw error: %s", raw)
	}
	if strings.Contains(w.Body.String(), upstream) {
		t.Fatalf("the page was given the raw error: %s", w.Body)
	}
	if strings.Contains(w.Body.String(), "DUMMY_QUERY_DIRECTORY_806") {
		t.Fatalf("the page was given the query: %s", w.Body)
	}
}
