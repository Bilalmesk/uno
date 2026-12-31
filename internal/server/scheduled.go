package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleScheduled(w http.ResponseWriter, r *http.Request) {
	serveScheduled(w, r, s.mgr.ScheduledMessages)
}

func (s *Server) handleScheduleText(w http.ResponseWriter, r *http.Request) {
	serveScheduleText(w, r, s.mgr.ScheduleText)
}

func serveScheduleText(w http.ResponseWriter, r *http.Request, submit func(context.Context, tg.ScheduledText) error) {
	w.Header().Set("Cache-Control", "no-store")
	var draft tg.ScheduledText
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	dec.DisallowUnknownFields()
	if r.Method != http.MethodPost || r.URL.RawQuery != "" || dec.Decode(&draft) != nil ||
		dec.Decode(new(any)) != io.EOF || !validDialogActionPeer(draft.Peer) || !draft.Valid() {
		fail(w, http.StatusBadRequest, errors.New("Check the destination, text and scheduled time."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := submit(ctx, draft); err != nil || ctx.Err() != nil {
		fail(w, http.StatusBadGateway, errors.New("Could not confirm scheduling. Refresh the queue before trying again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"peer": draft.Peer, "account": draft.Account, "schedule_date": draft.ScheduleDate,
		"repeat_period": draft.RepeatPeriod, "scheduled": true,
	})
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
