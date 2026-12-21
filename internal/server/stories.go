package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"uno/internal/tg"
)

// storyManager is the core surface the stories routes call, so a test can
// drive each status without a Telegram session.
type storyManager interface {
	Stories(ctx context.Context) (tg.StoriesView, error)
	MarkStoryViewed(ctx context.Context, peerKey string, storyID int, ghost bool) (tg.StoryViewResult, error)
	StoryMedia(ctx context.Context, peerKey string, storyID int, thumb bool) ([]byte, string, error)
}

type storyViewBody struct {
	Peer  string `json:"peer"`
	ID    int    `json:"id"`
	Ghost bool   `json:"ghost,omitempty"`
}

func writeStoryError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	var wait *tg.WaitError
	switch {
	case errors.As(err, &wait):
		status = http.StatusTooManyRequests
	case errors.Is(err, tg.ErrStoriesOffline):
		status = http.StatusServiceUnavailable
	case errors.Is(err, tg.ErrStoriesInvalid):
		status = http.StatusBadRequest
	case errors.Is(err, tg.ErrStoriesGone):
		status = http.StatusNotFound
	case errors.Is(err, tg.ErrStoriesStale):
		status = http.StatusConflict
	case errors.Is(err, tg.ErrStoriesUnconfirmed):
		status = http.StatusConflict
	case errors.Is(err, tg.ErrStoriesNoMedia), errors.Is(err, tg.ErrNoMediaThumbnail):
		status = http.StatusNotFound
	case errors.Is(err, tg.ErrStoriesUnavailable):
		status = http.StatusServiceUnavailable
	default:
		// Internal errors are not shown verbatim; the core's own sentences for
		// story failures are already typed errors or Telegram's humanError.
		fail(w, status, tg.ErrStoriesUnavailable)
		return
	}
	fail(w, status, err)
}

func validStoryKey(key string) bool {
	kind, raw, ok := strings.Cut(key, ":")
	if !ok || (kind != "user" && kind != "channel") {
		return false
	}
	for i, r := range raw {
		if r < '0' || r > '9' || (i == 0 && r == '0') {
			return false
		}
	}
	return raw != ""
}

func (s *Server) handleStories(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	view, err := s.stories.Stories(ctx)
	if err != nil {
		writeStoryError(w, err)
		return
	}
	if view.Peers == nil {
		view.Peers = []tg.StoryPeerView{}
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleStoryView(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var body storyViewBody
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validStoryKey(body.Peer) || body.ID <= 0 || body.ID > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("invalid story view"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := s.stories.MarkStoryViewed(ctx, body.Peer, body.ID, body.Ghost)
	if err != nil {
		writeStoryError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleStoryMedia(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	id, ok := parsePositiveID(r.URL.Query().Get("id"))
	if !ok || !validStoryKey(peer) {
		fail(w, http.StatusBadRequest, errors.New("invalid story media request"))
		return
	}
	thumb := r.URL.Query().Get("thumb") == "1"
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	data, mime, err := s.stories.StoryMedia(ctx, peer, id, thumb)
	if err != nil {
		writeStoryError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mime": mime,
		"size": len(data),
		"data": base64.StdEncoding.EncodeToString(data),
	})
}

func parsePositiveID(raw string) (int, bool) {
	if raw == "" || raw[0] == '0' {
		return 0, false
	}
	n := 0
	for _, r := range raw {
		if r < '0' || r > '9' {
			return 0, false
		}
		n = n*10 + int(r-'0')
		if n > 1<<31-1 {
			return 0, false
		}
	}
	return n, true
}
