package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"uno/internal/store"
)

// messageProtectionSource answers whether a message's content may leave the
// app. The page asks before it copies text, copies a picture or saves one,
// because those actions take bytes the page already holds and there is nothing
// else in the path that could refuse them.
type messageProtectionSource interface {
	ProtectionOf(context.Context, string, int) (store.Protection, error)
}

type messageProtectionBody struct {
	Peer  string `json:"peer"`
	MsgID int    `json:"msg_id"`
}

// handleMessageProtection answers allowed or protected, and nothing else is
// permission. An answer that could not be obtained is "unknown", which the page
// withholds on, so a failure here closes the gate rather than opening it.
func (s *Server) handleMessageProtection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var body messageProtectionBody
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(body.Peer) || body.MsgID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("protection needs a peer and a message id"))
		return
	}
	if s.protection == nil {
		writeJSON(w, http.StatusOK, map[string]any{"state": store.ProtectionUnknown.String(),
			"reason": "The app is not connected, so it cannot confirm this message may be copied."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	state, err := s.protection.ProtectionOf(ctx, strings.TrimSpace(body.Peer), body.MsgID)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"state": store.ProtectionUnknown.String(),
			"reason": "The app could not confirm that this message may be copied. Try again."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state.String()})
}
