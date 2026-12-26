package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"uno/internal/tg"
)

// discussionSource answers where a post's comments live. A field rather than a
// direct call on mgr so the route's status contract can be driven by a fake:
// "this post has no discussion" and "Telegram refused" reach the page as
// different statuses, and that mapping is the part that goes wrong quietly.
type discussionSource interface {
	Discussion(context.Context, string, int) (tg.DiscussionTarget, error)
}

// handleDiscussion answers where a post's comments live, so the page can open
// the discussion at the post's own copy of itself.
//
// A count that opens nothing is the defect this route closes, so every refusal
// is a status the page can act on rather than a failure it has to interpret:
// nothing to open is a 404, an account that cannot see the group is a 403, and
// an offline core is a 503.
func (s *Server) handleDiscussion(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	peer := query.Get("peer")
	id, err := strconv.Atoi(query.Get("id"))
	if !validDialogActionPeer(peer) || err != nil || id <= 0 || id > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("That comment request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	target, err := s.discussion.Discussion(ctx, peer, id)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrNoDiscussion), errors.Is(err, tg.ErrCommentsClosed):
			status = http.StatusNotFound
		case errors.Is(err, tg.ErrDiscussionBanned):
			status = http.StatusForbidden
		case errors.Is(err, tg.ErrDiscussionOffline):
			status = http.StatusServiceUnavailable
		case errors.Is(err, tg.ErrMessageActionStale):
			status = http.StatusConflict
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, target)
}
