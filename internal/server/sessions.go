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

// accountSessionsService is the slice of the Telegram manager the sessions
// endpoints need: list the account's sessions and end one of them.
type accountSessionsService interface {
	GetAccountSessions(context.Context) (tg.AccountSessions, error)
	EndAccountSession(context.Context, string, string, string) (bool, error)
}

// handleSessions serves GET /api/account/sessions (the list) and
// POST /api/account/sessions/end (end one session). The route pattern already
// fixes the method; the path separates the two operations.
func (s *Server) handleSessions(w http.ResponseWriter, r *http.Request) {
	serveSessions(w, r, s.mgr)
}

func serveSessions(w http.ResponseWriter, r *http.Request, service accountSessionsService) {
	w.Header().Set("Cache-Control", "no-store")
	ending := r.Method == http.MethodPost || strings.HasSuffix(r.URL.Path, "/end")
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if !ending {
		list, err := service.GetAccountSessions(ctx)
		if err != nil {
			failSessions(w, err)
			return
		}
		writeJSON(w, http.StatusOK, list)
		return
	}
	// Untrusted input: end requires the exact account id and the numeric hash
	// the list returned, and nothing else in the body.
	var request sessionsEndRequest
	if !decodeSessionsEnd(w, r, &request) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Give the account and the session to end.", "code": "invalid_session"})
		return
	}
	ok, err := service.EndAccountSession(ctx, request.AccountID, request.Hash, request.Generation)
	if err != nil {
		failSessions(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": ok})
}

func failSessions(w http.ResponseWriter, err error) {
	status, code := http.StatusBadGateway, "sessions_unavailable"
	switch {
	case errors.Is(err, tg.ErrSessionsNotConnected):
		status, code = http.StatusUnauthorized, "sessions_not_connected"
	case errors.Is(err, tg.ErrSessionsAccountChanged):
		status, code = http.StatusConflict, "sessions_account_changed"
	case errors.Is(err, tg.ErrSessionsUnknown):
		status, code = http.StatusConflict, "sessions_unknown"
	case errors.Is(err, tg.ErrSessionsCurrent):
		status, code = http.StatusConflict, "sessions_current"
	}
	writeJSON(w, status, map[string]string{"error": err.Error(), "code": code})
}

type sessionsEndRequest struct {
	AccountID  string `json:"account_id"`
	Hash       string `json:"hash"`
	Generation string `json:"generation"`
}

// decodeSessionsEnd accepts the exact account, device and connection token.
func decodeSessionsEnd(w http.ResponseWriter, r *http.Request, request *sessionsEndRequest) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(request); err != nil {
		return false
	}
	var trailing json.RawMessage
	if decoder.Decode(&trailing) != io.EOF {
		return false
	}
	id, err := strconv.ParseInt(request.AccountID, 10, 64)
	if err != nil || id <= 0 || strconv.FormatInt(id, 10) != request.AccountID {
		return false
	}
	hash, err := strconv.ParseInt(request.Hash, 10, 64)
	return err == nil && hash != 0 && request.Generation != "" && len(request.Generation) <= 80
}
