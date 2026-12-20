package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"uno/internal/tg"
)

// draftSaver is the core surface the draft route uses; a field on Server so a
// test can drive the status it produces without a Telegram session.
type draftSaver interface {
	SaveDraft(ctx context.Context, peerKey, text string, entities []tg.TextEntity) error
}

// handleDraft stores the composer text as this account's Telegram draft for
// the chat. Drafts are best-effort server-side: the text is validated here so
// an over-long draft is a 400, and an offline core is a 503 the page ignores
// (its local draft is already kept).
func (s *Server) handleDraft(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer     string          `json:"peer"`
		Text     *string         `json:"text"`
		Entities []tg.TextEntity `json:"entities"`
	}
	// Strict JSON: a body with stray fields, a missing text (which would read as
	// "clear the draft") or an invalid peer never reaches the core. An explicit
	// empty string is how a draft is cleared.
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF || !validDialogActionPeer(req.Peer) || req.Text == nil {
		fail(w, http.StatusBadRequest, errors.New("select a chat for the draft"))
		return
	}
	if tg.MessageTextUnits(*req.Text) > tg.MaxMessageTextUnits {
		fail(w, http.StatusBadRequest, tg.ErrMessageTooLong)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := s.draft.SaveDraft(ctx, req.Peer, *req.Text, req.Entities); err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrDraftOffline):
			status = http.StatusServiceUnavailable
		case errors.Is(err, tg.ErrMessageTooLong), errors.Is(err, tg.ErrMessageEmpty), errors.Is(err, tg.ErrEntityInvalid):
			status = http.StatusBadRequest
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
