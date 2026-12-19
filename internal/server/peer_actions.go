package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"uno/internal/tg"
)

// The same reason names the core accepts; the route refuses an unknown one
// before the call so a bad reason is a 400, not a server round trip.
func validReportReason(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "spam", "violence", "pornography", "childabuse", "copyright", "fake", "drugs", "personal", "other":
		return true
	}
	return false
}

// The profile dialog's relationship actions: block, unblock, report and add
// to contacts. Each maps to one real Telegram call in the core; the route only
// validates the shape and maps the core's typed errors to statuses. Nothing is
// applied optimistically: the route answers with the confirmed profile (or a
// plain ok for a report, which has no profile state to show).

// peerActionManager is the core surface these routes use, so a test can drive
// the status each answer produces without a Telegram session.
type peerActionManager interface {
	SetUserBlocked(ctx context.Context, key string, blocked bool) (tg.PeerProfile, error)
	ReportPeer(ctx context.Context, key, reason, comment string) error
	AddContact(ctx context.Context, key, first, last string) (tg.PeerProfile, error)
}

type peerActionBody struct {
	Peer    string `json:"peer"`
	Blocked *bool  `json:"blocked,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Comment string `json:"comment,omitempty"`
	First   string `json:"first,omitempty"`
	Last    string `json:"last,omitempty"`
}

func decodePeerActionBody(w http.ResponseWriter, r *http.Request, body *peerActionBody) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(body); err != nil || decoder.Decode(new(any)) != io.EOF || !validDialogActionPeer(body.Peer) {
		fail(w, http.StatusBadRequest, errors.New("invalid profile action"))
		return false
	}
	return true
}

func writePeerActionError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	switch {
	case errors.Is(err, tg.ErrPeerActionInvalid):
		status = http.StatusBadRequest
	case errors.Is(err, tg.ErrPeerActionOffline):
		status = http.StatusServiceUnavailable
	case errors.Is(err, tg.ErrPeerActionUnconfirmed):
		status = http.StatusConflict
	}
	fail(w, status, err)
}

func (s *Server) handlePeerBlock(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body peerActionBody
	if !decodePeerActionBody(w, r, &body) {
		return
	}
	if body.Blocked == nil || !strings.HasPrefix(body.Peer, "user:") {
		fail(w, http.StatusBadRequest, errors.New("blocking needs a user peer and the blocked flag"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	profile, err := s.peerActions.SetUserBlocked(ctx, body.Peer, *body.Blocked)
	if err != nil {
		writePeerActionError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, profile)
}

func (s *Server) handlePeerReport(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body peerActionBody
	if !decodePeerActionBody(w, r, &body) {
		return
	}
	if !validReportReason(body.Reason) {
		fail(w, http.StatusBadRequest, errors.New("choose a report reason"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.peerActions.ReportPeer(ctx, body.Peer, body.Reason, body.Comment); err != nil {
		writePeerActionError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handlePeerContactAdd(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body peerActionBody
	if !decodePeerActionBody(w, r, &body) {
		return
	}
	if !strings.HasPrefix(body.Peer, "user:") {
		fail(w, http.StatusBadRequest, errors.New("contacts are Telegram users"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	profile, err := s.peerActions.AddContact(ctx, body.Peer, body.First, body.Last)
	if err != nil {
		writePeerActionError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, profile)
}
