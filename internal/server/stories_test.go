package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"uno/internal/tg"
)

type fakeStoryManager struct {
	view      tg.StoriesView
	result    tg.StoryViewResult
	data      []byte
	mime      string
	err       error
	viewCalls []struct {
		peer  string
		id    int
		ghost bool
	}
	mediaCalls []struct {
		peer  string
		id    int
		thumb bool
	}
	storiesCalls int
}

func (f *fakeStoryManager) Stories(context.Context) (tg.StoriesView, error) {
	f.storiesCalls++
	if f.err != nil {
		return tg.StoriesView{}, f.err
	}
	return f.view, nil
}

func (f *fakeStoryManager) MarkStoryViewed(_ context.Context, peer string, id int, ghost bool) (tg.StoryViewResult, error) {
	f.viewCalls = append(f.viewCalls, struct {
		peer  string
		id    int
		ghost bool
	}{peer, id, ghost})
	if f.err != nil {
		return tg.StoryViewResult{}, f.err
	}
	if f.result.Peer == "" {
		return tg.StoryViewResult{Peer: peer, StoryID: id, Ghost: ghost, Viewed: !ghost}, nil
	}
	return f.result, nil
}

func (f *fakeStoryManager) StoryMedia(_ context.Context, peer string, id int, thumb bool) ([]byte, string, error) {
	f.mediaCalls = append(f.mediaCalls, struct {
		peer  string
		id    int
		thumb bool
	}{peer, id, thumb})
	if f.err != nil {
		return nil, "", f.err
	}
	if f.data == nil {
		return []byte("fixture"), f.mime, nil
	}
	return f.data, f.mime, nil
}

func storyRequest(f *fakeStoryManager, method, path, body string) *httptest.ResponseRecorder {
	s := &Server{stories: f}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/stories", s.handleStories)
	mux.HandleFunc("POST /api/stories/view", s.handleStoryView)
	mux.HandleFunc("GET /api/story/media", s.handleStoryMedia)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestStoriesRouteReturnsSafeShelfAndMapsErrors(t *testing.T) {
	f := &fakeStoryManager{view: tg.StoriesView{Peers: []tg.StoryPeerView{{
		Peer:      tg.StoryPeerInfo{Key: "channel:9", Kind: "channel", Title: "Daily News", Username: "dailynews", Verified: true},
		Stories:   []tg.StoryItemView{{ID: 5, Date: 100, ExpireAt: 200, Caption: "hi", MediaKind: "photo", HasThumb: true}},
		MaxReadID: 4, HasUnread: true,
	}}}}
	rec := storyRequest(f, http.MethodGet, "/api/stories", "")
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" || f.storiesCalls != 1 {
		t.Fatalf("stories: %d %s cache=%q calls=%d", rec.Code, rec.Body.String(), rec.Header().Get("Cache-Control"), f.storiesCalls)
	}
	var got tg.StoriesView
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || len(got.Peers) != 1 ||
		got.Peers[0].Peer.Key != "channel:9" || !got.Peers[0].HasUnread || len(got.Peers[0].Stories) != 1 ||
		got.Peers[0].Stories[0].ID != 5 || !got.Peers[0].Stories[0].HasThumb {
		t.Fatalf("stories body: %s (%v)", rec.Body.String(), err)
	}
	// An empty shelf is a JSON list, never null.
	f.view = tg.StoriesView{}
	rec = storyRequest(f, http.MethodGet, "/api/stories", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"peers":[]`) {
		t.Fatalf("empty shelf: %d %s", rec.Code, rec.Body.String())
	}

	for _, tc := range []struct {
		err  error
		want int
	}{
		{tg.ErrStoriesOffline, http.StatusServiceUnavailable},
		{tg.ErrStoriesUnavailable, http.StatusServiceUnavailable},
		{tg.ErrStoriesStale, http.StatusConflict},
		{tg.ErrStoriesUnconfirmed, http.StatusConflict},
		{&tg.WaitError{D: 7 * time.Second}, http.StatusTooManyRequests},
		{errors.New("boom"), http.StatusBadGateway},
	} {
		f.err = tc.err
		rec := storyRequest(f, http.MethodGet, "/api/stories", "")
		if rec.Code != tc.want {
			t.Fatalf("stories error %v => %d, want %d", tc.err, rec.Code, tc.want)
		}
		if strings.Contains(rec.Body.String(), "boom") {
			t.Fatalf("raw error leaked: %s", rec.Body.String())
		}
	}
}

func TestStoryViewRouteValidatesAndForwardsGhost(t *testing.T) {
	f := &fakeStoryManager{}
	rec := storyRequest(f, http.MethodPost, "/api/stories/view", `{"peer":"channel:9","id":5,"ghost":true}`)
	if rec.Code != http.StatusOK || len(f.viewCalls) != 1 || f.viewCalls[0].peer != "channel:9" ||
		f.viewCalls[0].id != 5 || !f.viewCalls[0].ghost {
		t.Fatalf("ghost view: %d %s calls=%+v", rec.Code, rec.Body.String(), f.viewCalls)
	}
	var got tg.StoryViewResult
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.Peer != "channel:9" || got.StoryID != 5 ||
		!got.Ghost || got.Viewed {
		t.Fatalf("ghost view body: %s (%v)", rec.Body.String(), err)
	}
	rec = storyRequest(f, http.MethodPost, "/api/stories/view", `{"peer":"user:17","id":3}`)
	if rec.Code != http.StatusOK || len(f.viewCalls) != 2 || f.viewCalls[1].peer != "user:17" ||
		f.viewCalls[1].id != 3 || f.viewCalls[1].ghost {
		t.Fatalf("normal view: %d %s calls=%+v", rec.Code, rec.Body.String(), f.viewCalls)
	}
	for _, body := range []string{
		`{"peer":"channel:9","id":0}`, `{"peer":"channel:9","id":-1}`, `{"peer":"channel:9","id":5,"extra":1}`,
		`{"peer":"chat:5","id":5}`, `{"peer":"channel:09","id":5}`, `{"peer":"channel:9","id":5}{}`,
		`{}`, `not json`,
	} {
		rec := storyRequest(f, http.MethodPost, "/api/stories/view", body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad view body %s: %d %s", body, rec.Code, rec.Body.String())
		}
	}
	if len(f.viewCalls) != 2 {
		t.Fatalf("invalid bodies called the core: %+v", f.viewCalls)
	}

	for _, tc := range []struct {
		err  error
		want int
	}{
		{tg.ErrStoriesOffline, http.StatusServiceUnavailable},
		{tg.ErrStoriesInvalid, http.StatusBadRequest},
		{tg.ErrStoriesGone, http.StatusNotFound},
		{tg.ErrStoriesStale, http.StatusConflict},
		{tg.ErrStoriesUnconfirmed, http.StatusConflict},
		{tg.ErrStoriesNoMedia, http.StatusNotFound},
		{&tg.WaitError{D: 2 * time.Second}, http.StatusTooManyRequests},
	} {
		f.err = tc.err
		if rec := storyRequest(f, http.MethodPost, "/api/stories/view", `{"peer":"channel:9","id":5}`); rec.Code != tc.want {
			t.Fatalf("view error %v => %d, want %d", tc.err, rec.Code, tc.want)
		}
	}
}

func TestStoryMediaRouteEncodesBytesAndRefusesBadRequests(t *testing.T) {
	f := &fakeStoryManager{data: []byte{0xff, 0xd8, 0xff, 0xe0}, mime: "image/jpeg"}
	rec := storyRequest(f, http.MethodGet, "/api/story/media?peer=channel:9&id=5&thumb=1", "")
	if rec.Code != http.StatusOK || len(f.mediaCalls) != 1 || f.mediaCalls[0].peer != "channel:9" ||
		f.mediaCalls[0].id != 5 || !f.mediaCalls[0].thumb {
		t.Fatalf("story media: %d %s calls=%+v", rec.Code, rec.Body.String(), f.mediaCalls)
	}
	var got struct {
		Mime string `json:"mime"`
		Size int    `json:"size"`
		Data string `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.Mime != "image/jpeg" || got.Size != 4 ||
		got.Data != base64.StdEncoding.EncodeToString(f.data) || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("story media body: %s (%v)", rec.Body.String(), err)
	}
	rec = storyRequest(f, http.MethodGet, "/api/story/media?peer=user:17&id=3", "")
	if rec.Code != http.StatusOK || len(f.mediaCalls) != 2 || f.mediaCalls[1].thumb {
		t.Fatalf("story media no thumb: %d calls=%+v", rec.Code, f.mediaCalls)
	}
	for _, target := range []string{
		"/api/story/media", "/api/story/media?peer=channel:9", "/api/story/media?peer=channel:9&id=0",
		"/api/story/media?peer=channel:9&id=-5", "/api/story/media?peer=channel:9&id=x",
		"/api/story/media?peer=chat:5&id=1", "/api/story/media?peer=channel:09&id=1",
		"/api/story/media?peer=channel:9&id=2147483648",
	} {
		if rec := storyRequest(f, http.MethodGet, target, ""); rec.Code != http.StatusBadRequest {
			t.Fatalf("bad media target %s: %d", target, rec.Code)
		}
	}
	if len(f.mediaCalls) != 2 {
		t.Fatalf("invalid media requests called the core: %+v", f.mediaCalls)
	}
	for _, tc := range []struct {
		err  error
		want int
	}{
		{tg.ErrStoriesGone, http.StatusNotFound},
		{tg.ErrStoriesNoMedia, http.StatusNotFound},
		{tg.ErrNoMediaThumbnail, http.StatusNotFound},
		{tg.ErrStoriesOffline, http.StatusServiceUnavailable},
		{tg.ErrStoriesStale, http.StatusConflict},
		{&tg.WaitError{D: time.Second}, http.StatusTooManyRequests},
	} {
		f.err = tc.err
		if rec := storyRequest(f, http.MethodGet, "/api/story/media?peer=channel:9&id=5", ""); rec.Code != tc.want {
			t.Fatalf("media error %v => %d, want %d", tc.err, rec.Code, tc.want)
		}
	}
}
