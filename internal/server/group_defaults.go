package server

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"

	"uno/internal/tg"
)

type defaultEdit struct {
	account, peer, revision string
	changes                 []string
}

func readDefaultEdit(body io.Reader) (defaultEdit, bool) {
	var d defaultEdit
	ok := readExactFields(body, map[string]any{"account_id": &d.account, "peer": &d.peer, "revision": &d.revision, "changes": &d.changes})
	return d, ok && validAccountID(d.account) && validDialogActionPeer(d.peer) && strings.HasPrefix(d.peer, "channel:") && len(d.revision) == 64 && len(d.changes) > 0 && len(d.changes) <= 19
}

func (s *Server) handleGroupDefaults(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	d, ok := readDefaultEdit(http.MaxBytesReader(w, r.Body, 2048))
	if !ok {
		fail(w, http.StatusBadRequest, tg.ErrGroupDefaults)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	result, err := s.mgr.EditGroupDefaults(ctx, d.account, d.peer, d.revision, d.changes)
	if err != nil || ctx.Err() != nil {
		fail(w, http.StatusConflict, tg.ErrGroupDefaults)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"peer": d.peer, "group_defaults": result})
}
