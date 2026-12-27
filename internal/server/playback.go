package server

import (
	"errors"
	"net/http"
	"strconv"
)

// The place a video was left lives in the core rather than in the page: a page
// that remembers is a page that forgets the moment the window closes, which is
// exactly the failure being fixed.
type playbackPlace struct {
	Peer     string  `json:"peer"`
	ID       int     `json:"id"`
	Position float64 `json:"position"`
	Duration float64 `json:"duration"`
}

func (s *Server) handlePlaybackPlace(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		peer := r.URL.Query().Get("peer")
		msgID, err := strconv.Atoi(r.URL.Query().Get("id"))
		if peer == "" || err != nil || msgID <= 0 {
			fail(w, http.StatusBadRequest, errors.New("peer and id are required"))
			return
		}
		place, ok, err := s.st.PlaybackPosition(peer, msgID)
		if err != nil {
			fail(w, http.StatusInternalServerError, errors.New("Uno could not read where this video was left."))
			return
		}
		if !ok || !place.WorthResuming() {
			writeJSON(w, http.StatusOK, map[string]any{"position": 0, "duration": 0})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"position": place.Position, "duration": place.Duration})
		return
	}
	var req playbackPlace
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if req.Peer == "" || req.ID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and id are required"))
		return
	}
	if err := s.st.SetPlaybackPosition(req.Peer, req.ID, req.Position, req.Duration); err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not save where this video was left."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": true})
}
