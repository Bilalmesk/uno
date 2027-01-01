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

// All six fields must be explicit. An omitted or null limit must never
// silently turn a bounded invite into one that lasts forever.
func readInviteOptions(body io.Reader) (string, string, tg.InviteOptions, bool) {
	var account, peer *string
	var hours, uses *int
	var title *string
	var approval *bool
	fields := map[string]any{"account_id": &account, "peer": &peer, "hours": &hours, "uses": &uses, "title": &title, "approval": &approval}
	var empty tg.InviteOptions
	if !readExactFields(body, fields) ||
		account == nil || peer == nil || hours == nil || uses == nil || title == nil || approval == nil {
		return "", "", empty, false
	}
	opts := tg.InviteOptions{Hours: *hours, Uses: *uses, Title: *title, Approval: *approval}
	return *account, *peer, opts, validAccountID(*account) && validDialogActionPeer(*peer) && strings.HasPrefix(*peer, "channel:") && opts.Valid()
}

// Require one complete object. Callers supply fresh field maps and check
// nullable pointers before using default-sensitive values.
func readExactFields(body io.Reader, fields map[string]any) bool {
	dec := json.NewDecoder(body)
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return false
	}
	for dec.More() {
		token, err := dec.Token()
		name, ok := token.(string)
		if err != nil || !ok || fields[name] == nil || dec.Decode(fields[name]) != nil {
			return false
		}
		delete(fields, name)
	}
	token, err := dec.Token()
	return err == nil && token == json.Delim('}') && len(fields) == 0 && dec.Decode(new(any)) == io.EOF
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	account, peer, opts, ok := readInviteOptions(http.MaxBytesReader(w, r.Body, 2048))
	if !ok {
		fail(w, http.StatusBadRequest, errors.New("invalid invite settings"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	link, err := s.mgr.CreateInvite(ctx, account, peer, opts)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrJoinRequestsNotAdmin) {
			status = http.StatusForbidden
		}
		if errors.Is(err, tg.ErrMessageActionStale) {
			status = http.StatusConflict
		}
		fail(w, status, tg.ErrInviteNotConfirmed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"peer": peer, "link": link})
}
