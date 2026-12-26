package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"uno/internal/store"
	"uno/internal/tg"
)

// replySource answers one quote whose original the page does not hold. A field
// rather than a direct call on mgr for the same reason as the rest: "not there
// any more" and "offline" are different answers to a row that is waiting.
type replySource interface {
	ReplySource(context.Context, string, int) (store.ReplyPreview, error)
}

// handleReplySource answers what a quote should print: the name and first line
// of the message it quotes, fetched once when this device does not hold it.
//
// The row draws this in place. Nothing here asks a person to press anything.
func (s *Server) handleReplySource(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	peer := query.Get("peer")
	id, err := strconv.Atoi(query.Get("id"))
	if !validDialogActionPeer(peer) || err != nil || id <= 0 || id > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("That quote request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	preview, err := s.replySource.ReplySource(ctx, peer, id)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrReplySourceGone):
			status = http.StatusNotFound
		case errors.Is(err, tg.ErrReplySourceOffline):
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, preview)
}
