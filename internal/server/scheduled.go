package server

import (
	"context"
	"net/http"
	"net/url"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleScheduled(w http.ResponseWriter, r *http.Request) {
	serveScheduled(w, r, s.mgr.ScheduledMessages)
}

func serveScheduled(w http.ResponseWriter, r *http.Request, load func(context.Context, string) (tg.ScheduledHistory, error)) {
	w.Header().Set("Cache-Control", "no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(q) != 1 || len(q["peer"]) != 1 || !validDialogActionPeer(q.Get("peer")) {
		fail(w, http.StatusBadRequest, tg.ErrScheduledHistory)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	result, err := load(ctx, q.Get("peer"))
	if err != nil || result.Peer != q.Get("peer") || result.Items == nil || ctx.Err() != nil {
		fail(w, http.StatusBadGateway, tg.ErrScheduledHistory)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
