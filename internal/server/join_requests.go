package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"uno/internal/store"
	"uno/internal/tg"
)

// joinRequestManager is the two calls these routes make, so a test can drive the
// status each answer produces without a Telegram session.
type joinRequestManager interface {
	JoinRequests(ctx context.Context, expectedAccount, channelKey string) ([]tg.JoinRequestInfo, error)
	DecideJoinRequest(ctx context.Context, expectedAccount, channelKey, userKey string, approve bool) error
}

// handleJoinRequests lists the people waiting to be let into a channel this
// account administers, and caches them per account and channel so a channel
// opened offline still says who is waiting instead of pretending nobody is.
func (s *Server) handleJoinRequests(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	values := r.URL.Query()["peer"]
	account := r.URL.Query().Get("account_id")
	if len(values) != 1 || !validDialogActionPeer(values[0]) || !validAccountID(account) {
		fail(w, http.StatusBadRequest, errors.New("listing join requests needs a channel and the account"))
		return
	}
	peer := values[0]
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	requests, err := s.joinReq.JoinRequests(ctx, account, peer)
	if err != nil {
		// A channel this account does not administer is refused by Telegram, and
		// the cache is not a substitute for the right: nothing is served for it.
		// Being offline is not that refusal. The manager reports it as
		// ErrMessageActionOffline, and serving the cache is the whole point of
		// keeping one: a channel opened without a connection still says who is
		// waiting instead of telling the user they are on the wrong account.
		if cached, cacheErr := s.st.ListJoinRequests(account, peer); cacheErr == nil && len(cached) > 0 &&
			(errors.Is(err, tg.ErrJoinRequestsUnavailable) || errors.Is(err, tg.ErrMessageActionOffline)) {
			writeJSON(w, http.StatusOK, map[string]any{"peer": peer, "requests": cached, "cached": true})
			return
		}
		failJoinRequests(w, err)
		return
	}
	if err := s.st.ReplaceJoinRequests(account, peer, joinRequestRows(account, peer, requests)); err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not store who is waiting."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"peer": peer, "requests": requests})
}

// handleJoinRequestDecision lets one person in or refuses them, and drops their
// cached row so the next read does not still say they are waiting.
func (s *Server) handleJoinRequestDecision(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var request struct {
		Account string `json:"account_id"`
		Peer    string `json:"peer"`
		User    string `json:"user"`
		Approve bool   `json:"approve"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(request.Peer) || !validAccountID(request.Account) ||
		!validDialogActionPeer(request.User) || !channelUserKey(request.User) {
		fail(w, http.StatusBadRequest, errors.New("a decision needs the channel, the person and the account"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.joinReq.DecideJoinRequest(ctx, request.Account, request.Peer, request.User, request.Approve); err != nil {
		failJoinRequests(w, err)
		return
	}
	dropped, err := s.st.DropJoinRequest(request.Account, request.Peer, request.User)
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("The decision was sent, but Uno could not update who is waiting."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "peer": request.Peer, "user": request.User, "approve": request.Approve, "cached_row_dropped": dropped})
}

func validAccountID(account string) bool {
	if account == "" {
		return false
	}
	value, err := strconv.ParseInt(account, 10, 64)
	return err == nil && value > 0
}

func channelUserKey(key string) bool {
	return len(key) > len("user:") && key[:len("user:")] == "user:"
}

func joinRequestRows(account, peer string, requests []tg.JoinRequestInfo) []store.JoinRequestRow {
	rows := make([]store.JoinRequestRow, 0, len(requests))
	for _, request := range requests {
		rows = append(rows, store.JoinRequestRow{
			Account:     account,
			Channel:     peer,
			UserKey:     request.UserKey,
			UserID:      request.UserID,
			Name:        request.Name,
			Username:    request.Username,
			RequestedAt: request.RequestedAt,
		})
	}
	return rows
}

// failJoinRequests says what happened in the words the rest of the app uses: a
// refusal from Telegram is the answer, not something to retry.
func failJoinRequests(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, tg.ErrJoinRequestsNotAdmin):
		fail(w, http.StatusForbidden, err)
	case errors.Is(err, tg.ErrJoinRequestStale):
		fail(w, http.StatusConflict, err)
	case errors.Is(err, tg.ErrJoinRequestsUnavailable):
		fail(w, http.StatusNotFound, err)
	case errors.Is(err, tg.ErrMessageActionStale):
		fail(w, http.StatusConflict, errors.New("This account is not the one that asked."))
	case errors.Is(err, tg.ErrMessageActionOffline):
		// Not an account problem: say what it is rather than blaming the login.
		fail(w, http.StatusServiceUnavailable, err)
	default:
		fail(w, http.StatusBadGateway, err)
	}
}
