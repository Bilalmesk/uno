package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// A reload has three answers, and the page tells the reader a different thing
// for each: nothing to recover, all of it recovered, or part of it with the
// distance that is still missing. The third is the one that used to be a
// sentence naming nothing.
func TestHistoryReloadAnswersWhatItReached(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, mgr, hub, nil)

	cases := []struct {
		name    string
		rec     tg.ChannelRecovery
		err     error
		code    int
		check   map[string]any
		message string
	}{
		{
			name:  "nothing to recover",
			rec:   tg.ChannelRecovery{},
			code:  200,
			check: map[string]any{"ran": false},
		},
		{
			name:  "recovered all of it",
			rec:   tg.ChannelRecovery{Ran: true, Recovered: 340, Reached: true},
			code:  200,
			check: map[string]any{"ran": true, "recovered": 340.0, "reached": true},
		},
		{
			name:  "recovered part of it",
			rec:   tg.ChannelRecovery{Ran: true, Recovered: 340, Reached: false, PtsBehind: 12000},
			code:  200,
			check: map[string]any{"ran": true, "recovered": 340.0, "reached": false, "pts_behind": 12000.0},
		},
		{
			name:  "the walk stopped part way",
			rec:   tg.ChannelRecovery{Ran: true, Recovered: 120, Reached: false, PtsBehind: 900},
			err:   errors.New("history did not move past the same message"),
			code:  502,
			check: map[string]any{"ran": true, "recovered": 120.0, "reached": false, "pts_behind": 900.0},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec, err := c.rec, c.err
			s.historyReload = func(context.Context, string) (tg.ChannelRecovery, error) {
				return rec, err
			}
			r := httptest.NewRecorder()
			s.mux.ServeHTTP(r, httptest.NewRequest("POST", "/api/history/reload",
				strings.NewReader(`{"peer":"channel:5"}`)))
			if r.Code != c.code {
				t.Fatalf("status %d %s, want %d", r.Code, r.Body.String(), c.code)
			}
			var body map[string]any
			if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil {
				t.Fatalf("body %q is not JSON: %v", r.Body.String(), err)
			}
			for k, want := range c.check {
				if got := body[k]; got != want {
					t.Fatalf("%s = %v, want %v (body %v)", k, got, want, body)
				}
			}
		})
	}
	s.historyReload = nil
}

// A reload has to name a chat, and it cannot run without a manager. Neither is
// a failure of the chat, so neither may reach the page as one.
func TestHistoryReloadRejectsUnnamedChatAndOfflineManager(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, mgr, hub, nil)

	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("POST", "/api/history/reload", strings.NewReader(`{}`)))
	if r.Code != 400 {
		t.Fatalf("an unnamed chat answered %d, want 400", r.Code)
	}

	s.mgr = nil
	r = httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("POST", "/api/history/reload",
		strings.NewReader(`{"peer":"channel:5"}`)))
	if r.Code != 503 {
		t.Fatalf("a reload with no connection answered %d, want 503", r.Code)
	}
}
