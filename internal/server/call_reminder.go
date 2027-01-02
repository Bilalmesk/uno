package server

import (
	"context"
	"net/http"
	"strings"
	"time"
	"uno/internal/tg"
)

func (s *Server) handleCallReminder(w http.ResponseWriter, r *http.Request) {
	serveCallReminder(w, r, s.mgr.SetCallReminder)
}
func serveCallReminder(w http.ResponseWriter, r *http.Request, set func(context.Context, string, string, string, bool) error) {
	w.Header().Set("Cache-Control", "no-store")
	var account, peer, revision string
	var subscribed *bool
	if !readExactFields(http.MaxBytesReader(w, r.Body, 1024), map[string]any{"account_id": &account, "peer": &peer, "revision": &revision, "subscribed": &subscribed}) || subscribed == nil || len(revision) != 64 || !validAccountID(account) || !validDialogActionPeer(peer) || strings.HasPrefix(peer, "user:") {
		fail(w, http.StatusBadRequest, tg.ErrCallReminder)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := set(ctx, account, peer, revision, *subscribed); err != nil || ctx.Err() != nil {
		fail(w, http.StatusConflict, tg.ErrCallReminder)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"peer": peer, "revision": revision, "subscribed": *subscribed})
}
