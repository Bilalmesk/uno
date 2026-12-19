package server

import (
	"context"
	"net/http"
	"time"

	"uno/internal/tg"
)

// handlePeerMembers answers the roster for one group or channel. It is a read
// of Telegram, never of the cache: a member list that is a day old names people
// who have left.
func (s *Server) handlePeerMembers(w http.ResponseWriter, r *http.Request) {
	servePeerMembers(w, r, s.mgr.ChatPeerMembers)
}

func servePeerMembers(w http.ResponseWriter, r *http.Request, load func(context.Context, string) (tg.PeerMembers, error)) {
	w.Header().Set("Cache-Control", "no-store")
	values := r.URL.Query()["peer"]
	if len(values) != 1 || !validDialogActionPeer(values[0]) {
		fail(w, http.StatusBadRequest, tg.ErrPeerMembersUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 9*time.Second)
	defer cancel()
	members, err := load(ctx, values[0])
	if err != nil {
		fail(w, http.StatusNotFound, tg.ErrPeerMembersUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, members)
}
