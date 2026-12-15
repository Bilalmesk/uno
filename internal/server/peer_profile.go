package server

import (
	"context"
	"net/http"
	"time"

	"uno/internal/tg"
)

func (s *Server) handlePeerProfile(w http.ResponseWriter, r *http.Request) {
	servePeerProfile(w, r, s.mgr.ChatPeerProfile)
}

func servePeerProfile(w http.ResponseWriter, r *http.Request, load func(context.Context, string) (tg.PeerProfile, error)) {
	w.Header().Set("Cache-Control", "no-store")
	values := r.URL.Query()["peer"]
	if len(values) != 1 || !validDialogActionPeer(values[0]) {
		fail(w, http.StatusBadRequest, tg.ErrPeerProfileUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	defer cancel()
	profile, err := load(ctx, values[0])
	if err != nil {
		fail(w, http.StatusNotFound, tg.ErrPeerProfileUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, profile)
}
