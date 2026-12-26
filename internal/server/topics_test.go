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

type fakeTopics struct {
	list tg.TopicList
	err  error
	peer string
}

func (f *fakeTopics) Topics(_ context.Context, peer string) (tg.TopicList, error) {
	f.peer = peer
	return f.list, f.err
}

func topicsServer(t *testing.T, fake *fakeTopics) *Server {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	s.topics = fake
	return s
}

// The route answers the rows the topic list draws, and an empty forum is an
// empty list rather than an error.
func TestTopicsRouteAnswersTopics(t *testing.T) {
	fake := &fakeTopics{list: tg.TopicList{
		Topics:   []tg.Topic{{ID: 11, Title: "Announcements", Unread: 3, TopMessage: 110}},
		Total:    1,
		Complete: true,
	}}
	s := topicsServer(t, fake)
	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/topics?peer=channel:20", nil))
	if r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q; body %s", r.Code, r.Header().Get("Cache-Control"), r.Body.String())
	}
	var body tg.TopicList
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Topics) != 1 || body.Topics[0].Title != "Announcements" || !body.Complete || fake.peer != "channel:20" {
		t.Fatalf("body %+v, asked %q", body, fake.peer)
	}

	empty := topicsServer(t, &fakeTopics{})
	r = httptest.NewRecorder()
	empty.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/topics?peer=channel:20", nil))
	if r.Code != 200 {
		t.Fatalf("empty forum: status %d, want 200", r.Code)
	}
	if err := json.Unmarshal(r.Body.Bytes(), &body); err != nil || body.Topics == nil || len(body.Topics) != 0 {
		t.Fatalf("empty forum: body %s, want an empty list", r.Body.String())
	}
}

// A chat that is not a forum, an offline core and a peer that is not a chat are
// three different answers.
func TestTopicsRouteAnswersNotAForumAndOffline(t *testing.T) {
	notForum := topicsServer(t, &fakeTopics{err: tg.ErrTopicsNotForum})
	r := httptest.NewRecorder()
	notForum.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/topics?peer=channel:20", nil))
	if r.Code != 409 {
		t.Fatalf("not a forum: status %d, want 409", r.Code)
	}

	offline := topicsServer(t, &fakeTopics{err: tg.ErrTopicsOffline})
	r = httptest.NewRecorder()
	offline.mux.ServeHTTP(r, httptest.NewRequest("GET", "/api/topics?peer=channel:20", nil))
	if r.Code != 503 {
		t.Fatalf("offline: status %d, want 503", r.Code)
	}

	for _, target := range []string{"/api/topics", "/api/topics?peer=nonsense"} {
		fake := &fakeTopics{}
		s := topicsServer(t, fake)
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", target, nil))
		if r.Code != 400 || fake.peer != "" {
			t.Fatalf("%s: status %d, asked %q; want 400 and no core call", target, r.Code, fake.peer)
		}
	}
}
