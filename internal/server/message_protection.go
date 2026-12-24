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

	"uno/internal/store"
)

// messageProtectionSource answers whether a message's content may leave the
// app. The page asks before it copies text, copies a picture or saves one,
// because those actions take bytes the page already holds and there is nothing
// else in the path that could refuse them.
type messageProtectionSource interface {
	ProtectionOf(context.Context, string, int, string) (store.Protection, error)
	ProtectionOfEach(context.Context, string, []int, map[int]string) (map[int]store.Protection, error)
}

// A selection is copied as one action, so it is answered as one request. The
// cap is what keeps a long selection from turning into an unbounded Telegram
// call; past it the page asks about what it can show and refuses the rest.
const maxProtectionIDs = 200

type messageProtectionBody struct {
	Peer  string `json:"peer"`
	MsgID int    `json:"msg_id"`
	IDs   []int  `json:"ids"`
	// The picture the page is showing, as the core stamped it. An answer about
	// a different revision is not an answer about what the person sees.
	Revision  string            `json:"revision"`
	Revisions map[string]string `json:"revisions"`
}

// handleMessageProtection answers allowed or protected, and nothing else is
// permission. An answer that could not be obtained is "unknown", which the page
// withholds on, so a failure here closes the gate rather than opening it.
//
// One message answers as {"state": ...}; a set answers as {"states": {id: ...}}
// with a message missing from it meaning unknown, which withholds.
func (s *Server) handleMessageProtection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	var body messageProtectionBody
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(body.Peer) {
		fail(w, http.StatusBadRequest, errors.New("protection needs a peer and a message id"))
		return
	}
	peer := strings.TrimSpace(body.Peer)
	if len(body.IDs) > 0 {
		if len(body.IDs) > maxProtectionIDs {
			fail(w, http.StatusBadRequest, errors.New("protection was asked about too many messages at once"))
			return
		}
		for _, id := range body.IDs {
			if id <= 0 {
				fail(w, http.StatusBadRequest, errors.New("protection needs a peer and a message id"))
				return
			}
		}
		if s.protection == nil {
			writeJSON(w, http.StatusOK, map[string]any{"states": map[string]string{},
				"reason": "The app is not connected, so it cannot confirm these messages may be copied."})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		asked := make(map[int]string, len(body.Revisions))
		for raw, revision := range body.Revisions {
			if id, convErr := strconv.Atoi(raw); convErr == nil && id > 0 {
				asked[id] = revision
			}
		}
		states, err := s.protection.ProtectionOfEach(ctx, peer, body.IDs, asked)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"states": map[string]string{},
				"reason": "The app could not confirm that these messages may be copied. Try again."})
			return
		}
		out := make(map[string]string, len(states))
		for id, state := range states {
			out[strconv.Itoa(id)] = state.String()
		}
		writeJSON(w, http.StatusOK, map[string]any{"states": out})
		return
	}
	if body.MsgID <= 0 {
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
	state, err := s.protection.ProtectionOf(ctx, peer, body.MsgID, body.Revision)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"state": store.ProtectionUnknown.String(),
			"reason": "The app could not confirm that this message may be copied. Try again."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state.String()})
}
