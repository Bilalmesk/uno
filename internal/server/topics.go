package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"uno/internal/tg"
)

// topicSource answers a forum's topics. A field rather than a direct call on
// mgr for the same reason as the rest: a chat that is not a forum and an empty
// forum are different answers, and the page draws them differently.
type topicSource interface {
	Topics(context.Context, string) (tg.TopicList, error)
}

// handleTopics answers a forum's topics.
//
// A chat that is not a forum is a 409 rather than an empty list: the page keeps
// drawing the history it has, and the answer says why there is no topic list
// instead of pretending the forum is empty.
func (s *Server) handleTopics(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	if !validDialogActionPeer(peer) {
		fail(w, http.StatusBadRequest, errors.New("That topic request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	list, err := s.topics.Topics(ctx, peer)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrTopicsNotForum):
			status = http.StatusConflict
		case errors.Is(err, tg.ErrTopicsOffline):
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	if list.Topics == nil {
		list.Topics = []tg.Topic{}
	}
	writeJSON(w, http.StatusOK, list)
}
