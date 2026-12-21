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

	"uno/internal/tg"
)

func TestPublicSearchFailureKeepsQueryAndRawErrorOutOfDiagnostics(t *testing.T) {
	const query = "DUMMY_QUERY_DIRECTORY_806"
	const upstream = "DUMMY_UPSTREAM_DIRECTORY_329"
	cases := []struct {
		name, code string
		err        error
		status     int
		wait       float64
	}{
		{"refused", tg.SearchRefused, errors.New(upstream), http.StatusBadGateway, 0},
		{"known wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, &tg.WaitError{D: 1250 * time.Millisecond}), http.StatusTooManyRequests, 2},
		{"raw known wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, tgerr.New(420, "FLOOD_WAIT_30")), http.StatusTooManyRequests, 30},
		{"unknown wait", tg.SearchFlood, fmt.Errorf("%s: %w", upstream, &tg.WaitError{}), http.StatusTooManyRequests, 0},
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
			servePublicSearch(w, httptest.NewRequest(http.MethodGet, "/api/search/public?q="+url.QueryEscape(query), nil),
				func(_ context.Context, got string) (tg.PublicSearch, error) {
					if got != query {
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
			for _, got := range []string{w.Body.String(), string(raw), diagnostics.Body.String()} {
				if strings.Contains(got, query) || strings.Contains(got, upstream) {
					t.Fatal("synthetic directory query or upstream error leaked")
				}
			}
		})
	}
}
