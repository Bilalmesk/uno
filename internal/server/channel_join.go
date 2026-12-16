package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

// handleChannelJoin is the Join button. Opening a public channel is a read, so
// this is the one request that makes the account a member, and it only runs
// when a person presses Join.
func (s *Server) handleChannelJoin(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 512)
	var req struct {
		Peer string `json:"peer"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(req.Peer) {
		fail(w, http.StatusBadRequest, errors.New("joining needs a channel"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	status, err := s.mgr.JoinChannel(ctx, req.Peer)
	if err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "peer": req.Peer, "status": status})
}
