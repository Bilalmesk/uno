package server

import (
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/catalog/tmdb"
)

func TestTMDBCredentialCanBeSavedReplacedAndRemovedWithoutExposingIt(t *testing.T) {
	s := &Server{dir: t.TempDir(), tmdb: tmdb.New()}
	fakeKey := strings.Repeat("a", 32)
	handle := func(method string, body string, status int, configured string) {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleTMDBSettings(w, httptest.NewRequest(method, "/api/vault/tmdb", strings.NewReader(body)))
		if w.Code != status || strings.Contains(w.Body.String(), fakeKey) || (configured != "" && !strings.Contains(w.Body.String(), configured)) || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d %s", method, w.Code, w.Body.String())
		}
	}
	handle("GET", "", 200, `"configured":false`)
	handle("PUT", `{"credential":"not a key"}`, 400, "")
	handle("PUT", `{"credential":"`+fakeKey+`"}`, 200, `"configured":true`)
	handle("PUT", `{"credential":"header.payload.signature"}`, 200, `"configured":true`)
	handle("GET", "", 200, `"configured":true`)
	handle("DELETE", "", 200, `"configured":false`)
	handle("GET", "", 200, `"configured":false`)
	w := httptest.NewRecorder()
	s.handleTMDBSearch(w, httptest.NewRequest("POST", "/api/vault/tmdb/search", strings.NewReader(`{"query":"Example","kind":"movie"}`)))
	if w.Code != 409 {
		t.Fatalf("search with no credential: %d %s", w.Code, w.Body.String())
	}
}
