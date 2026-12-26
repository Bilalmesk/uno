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

type fakeDiscussion struct {
	target tg.DiscussionTarget
	err    error
	peer   string
	id     int
}

func (f *fakeDiscussion) Discussion(_ context.Context, peer string, id int) (tg.DiscussionTarget, error) {
	f.peer, f.id = peer, id
	return f.target, f.err
}

func discussionServer(t *testing.T, fake *fakeDiscussion) *Server {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	s.discussion = fake
	return s
}

// The route answers with the discussion's own peer key and the id the post
// carries there, which is what the history lands on.
func TestDiscussionRouteReturnsTheCopyToLandOn(t *testing.T) {
	fake := &fakeDiscussion{target: tg.DiscussionTarget{PeerKey: "channel:99", MsgID: 555}}
	s := discussionServer(t, fake)
	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/discussion?peer=channel:10&id=17", nil))
	if r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q; body %s", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}
	var got tg.DiscussionTarget
	if err := json.Unmarshal(r.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got != fake.target || fake.peer != "channel:10" || fake.id != 17 {
		t.Fatalf("body %+v, asked %q/%d", got, fake.peer, fake.id)
	}
}

// Every refusal is a status the page can act on, and the sentence travels with
// it so the interface never invents its own wording for a Telegram answer.
func TestDiscussionRouteAnswersRefusalsWithTheirOwnStatus(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code int
	}{
		{"no discussion", tg.ErrNoDiscussion, 404},
		{"comments closed", tg.ErrCommentsClosed, 404},
		{"banned", tg.ErrDiscussionBanned, 403},
		{"offline", tg.ErrDiscussionOffline, 503},
		{"session changed", tg.ErrMessageActionStale, 409},
	}
	for _, c := range cases {
		s := discussionServer(t, &fakeDiscussion{err: c.err})
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/discussion?peer=channel:10&id=17", nil))
		if r.Code != c.code {
			t.Fatalf("%s: status %d, want %d; body %s", c.name, r.Code, c.code, r.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body["error"] != c.err.Error() {
			t.Fatalf("%s: sentence %q, want %q", c.name, body["error"], c.err.Error())
		}
	}
}

// A request that cannot name a post is refused before Telegram is asked, and
// nothing about a malformed peer reaches the core.
func TestDiscussionRouteRejectsWhatItCannotOpen(t *testing.T) {
	for _, target := range []string{
		"/api/discussion?peer=channel:10",
		"/api/discussion?peer=channel:10&id=0",
		"/api/discussion?peer=channel:10&id=abc",
		"/api/discussion?peer=nonsense&id=17",
		"/api/discussion?peer=channel:0&id=17",
	} {
		fake := &fakeDiscussion{}
		s := discussionServer(t, fake)
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", target, nil))
		if r.Code != 400 {
			t.Fatalf("%s: status %d, want 400", target, r.Code)
		}
		if fake.peer != "" || fake.id != 0 {
			t.Fatalf("%s: asked the core anyway: %q/%d", target, fake.peer, fake.id)
		}
	}
}
