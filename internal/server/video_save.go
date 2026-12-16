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
	// Request fields cannot grant this capability. The current shell can
	// issue it only after rebuilding a video Save from native choices.
	if !nativeexport.FromPicker(r.Context()) {
		fail(w, http.StatusNotFound, errors.New("Video saving is available through the Uno desktop file picker."))
		return
	}
	var req struct {
		Peer        string  `json:"peer"`
		ID          int     `json:"msg_id"`
		Destination *string `json:"destination"`
		Directory   *string `json:"directory"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(req.Peer) || req.ID <= 0 || req.ID > 1<<31-1 ||
		(req.Destination == nil) == (req.Directory == nil) ||
		(req.Destination != nil && !nativeexport.Destination(*req.Destination)) ||
		(req.Directory != nil && len(*req.Directory) > 3800) {
		fail(w, http.StatusBadRequest, errors.New("Choose a valid video and save location."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
	defer cancel()
	target := nativeexport.VideoTarget{}
	if req.Directory != nil {
		target.Automatic = true
		target.Path = *req.Directory
	} else {
		target.Path = *req.Destination
	}
	if err := s.mgr.SaveVideo(ctx, req.Peer, req.ID, target); err != nil {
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
			if target.Automatic {
				err = errors.New("This video already has a file in the download folder. Uno did not replace it.")
			}
		case errors.Is(err, nativeexport.ErrDownloadFolder), errors.Is(err, nativeexport.ErrVideoType):
			status = http.StatusUnprocessableEntity
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
