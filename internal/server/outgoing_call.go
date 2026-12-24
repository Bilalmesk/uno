package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

type callIdentity struct {
	ID      string `json:"id"`
	Account string `json:"account"`
}

func decodeCall(w http.ResponseWriter, r *http.Request, body any, identity *callIdentity) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(body) == nil && dec.Decode(new(any)) == io.EOF && len(identity.ID) == 36 && uuid.Validate(identity.ID) == nil && identity.Account != "" {
		return true
	}
	fail(w, http.StatusBadRequest, errors.New("invalid call request"))
	return false
}

// The native shell tracks this exact core reply before it offers its own
// one-use camera consent. A held, stale, or non-video request cannot qualify.
func (s *Server) handleCallCameraIntent(w http.ResponseWriter, r *http.Request) {
	var req struct {
		callIdentity
		Peer  string `json:"peer"`
		Video *bool  `json:"video"`
	}
	if !decodeCall(w, r, &req, &req.callIdentity) {
		return
	}
	if req.Video == nil || !*req.Video || !validDialogActionPeer(req.Peer) || !strings.HasPrefix(req.Peer, "user:") {
		fail(w, http.StatusBadRequest, errors.New("invalid camera intent"))
		return
	}
	if err := s.mgr.AuthorizeOutgoingCamera(r.Context(), req.Account, req.Peer); err != nil {
		fail(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"camera_intent": true, "id": req.ID, "account": req.Account, "peer": req.Peer})
}

func (s *Server) handleOutgoingCall(w http.ResponseWriter, r *http.Request) {
	var req struct {
		callIdentity
		Peer  string `json:"peer"`
		Video *bool  `json:"video"`
		Offer string `json:"offer"`
	}
	if !decodeCall(w, r, &req, &req.callIdentity) {
		return
	}
	if req.Video == nil || req.Offer == "" || !validDialogActionPeer(req.Peer) || !strings.HasPrefix(req.Peer, "user:") {
		fail(w, http.StatusBadRequest, errors.New("select a person and call mode"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	answer, err := s.mgr.StartOutgoingCall(ctx, req.ID, req.Account, req.Peer, *req.Video, req.Offer)
	if err != nil {
		fail(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": req.ID, "sdp": answer})
}

func (s *Server) handleEndOutgoingCall(w http.ResponseWriter, r *http.Request) {
	var req callIdentity
	if !decodeCall(w, r, &req, &req) {
		return
	}
	s.mgr.EndOutgoingCall(req.ID, req.Account)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
