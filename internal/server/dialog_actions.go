package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"uno/internal/tg"
)

type dialogActionRequest struct {
	Peer   string          `json:"peer"`
	Action tg.DialogAction `json:"action"`
}

func validDialogActionPeer(key string) bool {
	kind, raw, ok := strings.Cut(key, ":")
	if !ok || (kind != "user" && kind != "chat" && kind != "channel") {
		return false
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == raw
}

func (s *Server) handleDialogAction(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var req dialogActionRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&req)
	if err != nil || decoder.Decode(new(any)) != io.EOF || !validDialogActionPeer(req.Peer) || !req.Action.Valid() {
		fail(w, http.StatusBadRequest, errors.New("select a supported action for a valid chat"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.mgr.ActOnDialog(ctx, req.Peer, req.Action); err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrDialogNotFound) {
			status = http.StatusNotFound
		} else if errors.Is(err, tg.ErrDialogOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
