package server

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

type fakePins struct {
	list tg.PinList
	err  error
	peer string
}

func (f *fakePins) Pins(_ context.Context, peer string) (tg.PinList, error) {
	f.peer = peer
	return f.list, f.err
}

func pinsServer(t *testing.T, fake *fakePins) *Server {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	s.pins = fake
	return s
}

// The list reaches the page as ids in Telegram's order, and a chat with nothing
// pinned answers an empty list rather than an error.
func TestPinsRouteAnswersIDs(t *testing.T) {
	fake := &fakePins{list: tg.PinList{IDs: []int{900, 700}, Total: 2, Complete: true}}
	s := pinsServer(t, fake)
	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/pins?peer=channel:10", nil))
	if r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q; body %s", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}
	var body tg.PinList
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.IDs) != 2 || body.IDs[0] != 900 || body.IDs[1] != 700 || !body.Complete || body.Total != 2 || fake.peer != "channel:10" {
		t.Fatalf("body %+v, asked %q", body, fake.peer)
	}

	empty := pinsServer(t, &fakePins{})
	r = httptest.NewRecorder()
	empty.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/pins?peer=channel:10", nil))
	if r.Code != 200 {
		t.Fatalf("nothing pinned: status %d, want 200", r.Code)
	}
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil || body.IDs == nil || len(body.IDs) != 0 {
		t.Fatalf("nothing pinned: body %s, want an empty list", r.Body.String())
	}
}

// An offline core is its own status and its own sentence, and a peer that is
// not a chat is refused before the core is asked anything.
func TestPinsRouteRefusesWhatItCannotAnswer(t *testing.T) {
	offline := pinsServer(t, &fakePins{err: tg.ErrPinsOffline})
	r := httptest.NewRecorder()
	offline.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/pins?peer=channel:10", nil))
	if r.Code != 503 {
		t.Fatalf("offline: status %d, want 503", r.Code)
	}

	for _, target := range []string{"/api/pins", "/api/pins?peer=nonsense", "/api/pins?peer=channel:0"} {
		fake := &fakePins{}
		s := pinsServer(t, fake)
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", target, nil))
		if r.Code != 400 {
			t.Fatalf("%s: status %d, want 400", target, r.Code)
		}
		if fake.peer != "" {
			t.Fatalf("%s: asked the core anyway: %q", target, fake.peer)
		}
	}
}
