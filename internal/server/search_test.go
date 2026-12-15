package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"uno/internal/store"
)

func TestCachedSearchAndHistoryWindowHandlers(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for _, m := range []store.Message{
		{PeerKey: "user:1", MsgID: 10, Text: "amber match"},
		{PeerKey: "user:1", MsgID: 11, Text: "nearby message"},
		{PeerKey: "user:2", MsgID: 10, Text: "amber match"},
	} {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	// No Telegram manager: both operations must use the local cache only.
	s := &Server{st: st}
	search := httptest.NewRecorder()
	s.handleSearch(search, httptest.NewRequest(http.MethodGet, "/api/search?q=amber&peer=user%3A1", nil))
	var hits struct{ Hits []store.SearchHit }
	if err := json.Unmarshal(search.Body.Bytes(), &hits); err != nil || search.Code != http.StatusOK ||
		len(hits.Hits) != 1 || hits.Hits[0].PeerKey != "user:1" {
		t.Fatalf("search: status %d, body %q, error %v", search.Code, search.Body, err)
	}
	history := httptest.NewRecorder()
	s.handleMessages(history, httptest.NewRequest(http.MethodGet, "/api/messages?peer=user%3A1&around=10", nil))
	var page struct{ Messages []store.Message }
	if err := json.Unmarshal(history.Body.Bytes(), &page); err != nil || history.Code != http.StatusOK ||
		len(page.Messages) != 2 || page.Messages[0].MsgID != 10 || page.Messages[1].MsgID != 11 {
		t.Fatalf("history: status %d, body %q, error %v", history.Code, history.Body, err)
	}
	for _, want := range []struct {
		value string
		code  int
	}{{"0", http.StatusBadRequest}, {"bad", http.StatusBadRequest}, {"99", http.StatusNotFound}} {
		history := httptest.NewRecorder()
		s.handleMessages(history, httptest.NewRequest(http.MethodGet, "/api/messages?peer=user%3A1&around="+want.value, nil))
		if history.Code != want.code {
			t.Errorf("around=%s: got %d, want %d", want.value, history.Code, want.code)
		}
	}
}
