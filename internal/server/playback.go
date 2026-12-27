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

// handleNextEpisode answers what plays after this video. A message that is not
// a series episode, or the last one in the channel, has no next: the player is
// told so rather than being given something to guess with.
func (s *Server) handleNextEpisode(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	msgID, err := strconv.Atoi(r.URL.Query().Get("id"))
	if peer == "" || err != nil || msgID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and id are required"))
		return
	}
	next, series, season, ok, err := s.st.NextEpisode(peer, msgID)
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read the next episode."))
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"next": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"next": map[string]any{
		"id": next.MsgID, "episode": next.Episode, "episode_end": next.EpisodeEnd,
		"season": season, "quality": next.Quality, "title": next.Title, "series": series,
	}})
}
