package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"uno/internal/tg"
)

// reloadHistory runs the recovery this route serves.
//
// A field rather than a direct call on mgr, like the rest of the routes: the
// answer the page gets for a chat that had nothing to recover, one that
// recovered fully and one that recovered part of the way is a contract, and a
// contract is tested with a fake.
func (s *Server) reloadHistory(ctx context.Context, peer string) (tg.ChannelRecovery, error) {
	if s.historyReload != nil {
		return s.historyReload(ctx, peer)
	}
	return s.mgr.ReloadHistory(ctx, peer)
}

// handleHistoryReload re-establishes the update state behind one chat and
// answers with what it actually reached.
//
// This is the half of "Reload history" that was missing. Asking Telegram for
// the same page again over a gapped channel returns the same stale window,
// because the gap sits behind the pts; only paging the channel's history from
// its top message brings the messages back. The numbers in the answer are what
// the reader is told: how many messages came back, and when the walk could not
// reach known ground, how far behind the chat still is. A sentence that names
// none of that is the thing this route exists to replace.
func (s *Server) handleHistoryReload(w http.ResponseWriter, r *http.Request) {
	if s.mgr == nil {
		fail(w, http.StatusServiceUnavailable, errors.New("Not connected to Telegram yet."))
		return
	}
	var req struct {
		Peer string `json:"peer"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.Peer == "" {
		fail(w, http.StatusBadRequest, errors.New("No chat was named."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	rec, err := s.reloadHistory(ctx, req.Peer)
	if err != nil {
		// The recovery stopped part way. The numbers still say how far it got,
		// so the page reports that instead of a sentence that names nothing.
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error":      err.Error(),
			"ran":        rec.Ran,
			"recovered":  rec.Recovered,
			"reached":    rec.Reached,
			"pts_behind": rec.PtsBehind,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ran":        rec.Ran,
		"recovered":  rec.Recovered,
		"reached":    rec.Reached,
		"pts_behind": rec.PtsBehind,
	})
}
