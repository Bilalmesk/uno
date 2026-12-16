package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

// handleFolderAdd is the Add Folder dialog's button. The open path only reads a
// folder link; this is the one request that adds the folder and joins the chats
// the person left ticked.
func (s *Server) handleFolderAdd(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	var req struct {
		Slug  string   `json:"slug"`
		Peers []string `json:"peers"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF || req.Slug == "" ||
		len(req.Peers) > 200 {
		fail(w, http.StatusBadRequest, errors.New("adding a folder needs the folder link and the chats to join"))
		return
	}
	for _, peer := range req.Peers {
		if !validDialogActionPeer(peer) {
			fail(w, http.StatusBadRequest, errors.New("adding a folder needs the chats to join"))
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	joined, err := s.mgr.JoinFolderLink(ctx, req.Slug, req.Peers)
	if err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "joined": joined})
}
