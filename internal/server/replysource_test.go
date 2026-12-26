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

type fakeReplySource struct {
	preview store.ReplyPreview
	err     error
	peer    string
	id      int
}

func (f *fakeReplySource) ReplySource(_ context.Context, peer string, id int) (store.ReplyPreview, error) {
	f.peer, f.id = peer, id
	return f.preview, f.err
}

func replySourceServer(t *testing.T, fake *fakeReplySource) *Server {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	s.replySource = fake
	return s
}

// The route answers the name and first line a quote prints, and a message that
// is gone and an offline core are their own answers.
func TestReplySourceRouteAnswersTheQuote(t *testing.T) {
	fake := &fakeReplySource{preview: store.ReplyPreview{Name: "Karim", Text: "the line that was quoted"}}
	s := replySourceServer(t, fake)
	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/reply-source?peer=channel:30&id=40", nil))
	if r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q; body %s", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}
	var body store.ReplyPreview
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Name != "Karim" || body.Text != "the line that was quoted" || fake.peer != "channel:30" || fake.id != 40 {
		t.Fatalf("body %+v, asked %q/%d", body, fake.peer, fake.id)
	}

	gone := replySourceServer(t, &fakeReplySource{err: tg.ErrReplySourceGone})
	r = httptest.NewRecorder()
	gone.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/reply-source?peer=channel:30&id=40", nil))
	if r.Code != 404 {
		t.Fatalf("gone: status %d, want 404", r.Code)
	}

	offline := replySourceServer(t, &fakeReplySource{err: tg.ErrReplySourceOffline})
	r = httptest.NewRecorder()
	offline.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/reply-source?peer=channel:30&id=40", nil))
	if r.Code != 503 {
		t.Fatalf("offline: status %d, want 503", r.Code)
	}

	for _, target := range []string{"/api/reply-source", "/api/reply-source?peer=channel:30", "/api/reply-source?peer=channel:30&id=0", "/api/reply-source?peer=nonsense&id=40"} {
		f := &fakeReplySource{}
		s := replySourceServer(t, f)
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", target, nil))
		if r.Code != 400 || f.peer != "" {
			t.Fatalf("%s: status %d, asked %q; want 400 and no core call", target, r.Code, f.peer)
		}
	}
}
