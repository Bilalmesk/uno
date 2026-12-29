package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/store"
)

// The route's job here is the status contract, not the search. A store read
// that failed used to answer 400, which told the page the query was wrong and
// left the failure out of diag entirely; the page's own harness proves what it
// does with a 500, and these two prove the server is what sends one.

func TestSearchRouteAnswersStoreFailureAsServerFault(t *testing.T) {
	const raw = "SQLITE_ERROR: no such table: messages"
	s := &Server{search: func(string, string, int) ([]store.SearchHit, error) {
		return nil, errors.New(raw)
	}}
	rec := httptest.NewRecorder()
	s.handleSearch(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=login", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error == "" {
		t.Fatal("a 500 with no sentence leaves the page nothing to say")
	}
	for _, leak := range []string{raw, "SQLITE", "table", "messages"} {
		if strings.Contains(body.Error, leak) {
			t.Fatalf("the store's own error left the process (%q in %q)", leak, body.Error)
		}
	}
}

func TestSearchRouteAsksTheStoreAndAnswersWhatItHolds(t *testing.T) {
	asked := ""
	limit := 0
	s := &Server{search: func(query, peerKey string, n int) ([]store.SearchHit, error) {
		asked, limit = query, n
		return nil, nil
	}}
	rec := httptest.NewRecorder()
	s.handleSearch(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=login&peer=user:1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 for a store that answered nothing; body %s", rec.Code, rec.Body.String())
	}
	if asked != "login" {
		t.Fatalf("the store was asked %q, want the query", asked)
	}
	if limit != 40 {
		t.Fatalf("limit = %d, want 40", limit)
	}
}
