package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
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
	ProtectionOf(context.Context, string, int) (store.Protection, error)
	ProtectionOfEach(context.Context, string, []int) (map[int]store.Protection, error)
}

// A selection is copied as one action, so it is answered as one request. The
// cap is what keeps a long selection from turning into an unbounded Telegram
// call; past it the page asks about what it can show and refuses the rest.
const maxProtectionIDs = 200

type messageProtectionBody struct {
	Peer  string `json:"peer"`
	MsgID int    `json:"msg_id"`
	IDs   []int  `json:"ids"`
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
	// The proof the installed build needs: this line can only exist if the
	// page's request crossed the shell's bridge and arrived here. It is written
	// before anything answers, because a request that arrives and is refused for
	// want of a session still proves the part that was broken.
	if protectionProbeEnabled() {
		log.Printf("protection probe: received /api/message-protection for %s/%d ids=%d", peer, body.MsgID, len(body.IDs))
	}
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
			probeProtection(peer, body.IDs, store.ProtectionUnknown)
			writeJSON(w, http.StatusOK, map[string]any{"states": map[string]string{},
				"reason": "The app is not connected, so it cannot confirm these messages may be copied."})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		states, err := s.protection.ProtectionOfEach(ctx, peer, body.IDs)
		if err != nil {
			probeProtection(peer, body.IDs, store.ProtectionUnknown)
			writeJSON(w, http.StatusOK, map[string]any{"states": map[string]string{},
				"reason": "The app could not confirm that these messages may be copied. Try again."})
			return
		}
		out := make(map[string]string, len(states))
		for id, state := range states {
			out[strconv.Itoa(id)] = state.String()
			probeProtection(peer, []int{id}, state)
		}
		writeJSON(w, http.StatusOK, map[string]any{"states": out})
		return
	}
	if body.MsgID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("protection needs a peer and a message id"))
		return
	}
	if s.protection == nil {
		probeProtection(peer, []int{body.MsgID}, store.ProtectionUnknown)
		writeJSON(w, http.StatusOK, map[string]any{"state": store.ProtectionUnknown.String(),
			"reason": "The app is not connected, so it cannot confirm this message may be copied."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	state, err := s.protection.ProtectionOf(ctx, peer, body.MsgID)
	if err != nil {
		probeProtection(peer, []int{body.MsgID}, store.ProtectionUnknown)
		writeJSON(w, http.StatusOK, map[string]any{"state": store.ProtectionUnknown.String(),
			"reason": "The app could not confirm that this message may be copied. Try again."})
		return
	}
	probeProtection(peer, []int{body.MsgID}, state)
	writeJSON(w, http.StatusOK, map[string]any{"state": state.String()})
}

// probeProtection writes down what a probe launch answered, and nothing at all
// in a normal launch. It is the only line the installed-app job reads, so it
// says the peer, the message and the answer in one place.
func probeProtection(peer string, ids []int, state store.Protection) {
	if !protectionProbeEnabled() {
		return
	}
	for _, id := range ids {
		log.Printf("protection probe: served /api/message-protection for %s/%d -> %s", peer, id, state.String())
	}
}
