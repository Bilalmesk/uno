package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"uno/internal/tg"
)

// joinRequestManager is the two calls these routes make, so a test can drive the
// status each answer produces without a Telegram session.
type joinRequestManager interface {
	JoinRequests(ctx context.Context, expectedAccount, channelKey string) ([]tg.JoinRequestInfo, func() bool, error)
	DecideJoinRequest(ctx context.Context, expectedAccount, channelKey, userKey, revision string, approve bool) error
}

// The cache is not a permission check. Applicant data is only returned
// from a current, complete live listing.
func (s *Server) handleJoinRequests(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	values := r.URL.Query()["peer"]
	accounts := r.URL.Query()["account_id"]
	if len(values) != 1 || !validDialogActionPeer(values[0]) || len(accounts) != 1 || !validAccountID(accounts[0]) {
		fail(w, http.StatusBadRequest, errors.New("listing join requests needs a channel and the account"))
		return
	}
	peer, account := values[0], accounts[0]
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	requests, stillCurrent, err := s.joinReq.JoinRequests(ctx, account, peer)
	if err != nil {
		failJoinRequests(w, err)
		return
	}
	// Prepare the reply before the last local session check. A fresh listing
	// is never cached, and neither serialization nor writing takes a manager
	// lease. This checks authority at handoff, not after bytes are sent.
	payload, err := json.Marshal(map[string]any{"peer": peer, "requests": requests})
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not prepare the join-request list."))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if stillCurrent == nil || !stillCurrent() || ctx.Err() != nil {
		failJoinRequests(w, tg.ErrJoinRequestsIncomplete)
		return
	}
	_, _ = w.Write(payload)
}

type joinRequestDecision struct {
	account, peer, user, revision string
	approve                      *bool
}

// An omitted or null choice is not a decline. Reject duplicate keys
// (including ambiguous account/peer fields) instead of choosing one.
func readJoinRequestDecision(body io.Reader) (joinRequestDecision, bool) {
	var request joinRequestDecision
	decoder := json.NewDecoder(body)
	if start, err := decoder.Token(); err != nil || start != json.Delim('{') {
		return request, false
	}
	seen := make(map[string]bool, 5)
	for decoder.More() {
		token, err := decoder.Token()
		name, stringKey := token.(string)
		if err != nil || !stringKey || seen[name] {
			return request, false
		}
		seen[name] = true
		var destination any
		switch name {
		case "account_id":
			destination = &request.account
		case "peer":
			destination = &request.peer
		case "user":
			destination = &request.user
		case "revision":
			destination = &request.revision
		case "approve":
			destination = &request.approve
		default:
			return request, false
		}
		if decoder.Decode(destination) != nil {
			return request, false
		}
	}
	end, err := decoder.Token()
	if err != nil || end != json.Delim('}') || decoder.Decode(new(any)) != io.EOF {
		return request, false
	}
	return request, request.approve != nil && request.revision != "" && validAccountID(request.account) &&
		validDialogActionPeer(request.peer) && validDialogActionPeer(request.user) && channelUserKey(request.user)
}

func (s *Server) handleJoinRequestDecision(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	request, valid := readJoinRequestDecision(http.MaxBytesReader(w, r.Body, 1024))
	if !valid {
		fail(w, http.StatusBadRequest, errors.New("a decision needs the channel, the person, the account, the review revision and an explicit choice"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.joinReq.DecideJoinRequest(ctx, request.account, request.peer, request.user, request.revision, *request.approve); err != nil {
		failJoinRequests(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "peer": request.peer, "user": request.user, "approve": *request.approve})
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
	case errors.Is(err, tg.ErrJoinRequestsIncomplete), errors.Is(err, tg.ErrJoinRequestDecisionUnavailable):
		fail(w, http.StatusServiceUnavailable, err)
	case errors.Is(err, tg.ErrMessageActionOffline):
		// Not an account problem: say what it is rather than blaming the login.
		fail(w, http.StatusServiceUnavailable, err)
	default:
		fail(w, http.StatusBadGateway, err)
	}
}
