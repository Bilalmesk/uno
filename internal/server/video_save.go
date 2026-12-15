package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"uno/internal/nativeexport"
	"uno/internal/tg"
)

func (s *Server) handleVideoSave(w http.ResponseWriter, r *http.Request) {
	if !nativeexport.FromPicker(r.Context()) {
		fail(w, http.StatusNotFound, errors.New("Video saving is available through the Uno desktop file picker."))
		return
	}
	var req struct {
		Peer        string `json:"peer"`
		ID          int    `json:"msg_id"`
		Destination string `json:"destination"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(req.Peer) || req.ID <= 0 || req.ID > 1<<31-1 || !nativeexport.Destination(req.Destination) {
		fail(w, http.StatusBadRequest, errors.New("Choose a valid video and save location."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
	defer cancel()
	if err := s.mgr.SaveVideo(ctx, req.Peer, req.ID, req.Destination); err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrVideoSaveUnavailable):
			status = http.StatusNotFound
		case errors.Is(err, tg.ErrVideoSaveProtected):
			status = http.StatusForbidden
		case errors.Is(err, tg.ErrVideoSaveOffline):
			status = http.StatusServiceUnavailable
		case errors.Is(err, nativeexport.ErrExists):
			status = http.StatusConflict
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
