package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleAdminLog(w http.ResponseWriter, r *http.Request) {
	serveAdminLog(w, r, s.mgr.AdminLog)
}

type loadAdminLog func(context.Context, string, string, string, int64) (tg.AdminPage, func() bool, error)

func serveAdminLog(w http.ResponseWriter, r *http.Request, load loadAdminLog) {
	w.Header().Set("Cache-Control", "no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	peer, account, filter := q.Get("peer"), q.Get("account_id"), q.Get("filter")
	if err != nil || len(q["peer"]) != 1 || len(q["account_id"]) != 1 || len(q["filter"]) != 1 || len(q["before"]) > 1 || !validAccountID(account) || !validDialogActionPeer(peer) {
		fail(w, http.StatusBadRequest, tg.ErrAdminLog)
		return
	}
	var before int64
	if q.Has("before") {
		before, err = strconv.ParseInt(q.Get("before"), 10, 64)
		if err != nil || before <= 0 || strconv.FormatInt(before, 10) != q.Get("before") {
			fail(w, http.StatusBadRequest, tg.ErrAdminLog)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	page, current, err := load(ctx, account, peer, filter, before)
	if err != nil {
		// The body is the stable sentinel, never the error the loader returned:
		// a wrapped one can carry raw detail from the core. The owner is asked
		// once more here, because a denial or a retry that belongs to an owner
		// which has since retired is a stale status rather than an answer for
		// whoever is current now.
		status := adminLogStatus(err)
		if current != nil && !current() {
			fail(w, http.StatusForbidden, tg.ErrAdminLog)
			return
		}
		fail(w, status, adminLogSentinel(err))
		return
	}
	// A page that belongs to a session which has since changed is not this
	// session's answer. It is the one 403 here that is not about authority, and
	// withdrawing on it is right either way: the answer came from an account
	// that is no longer the one asking.
	if page.Peer != peer || current == nil || !current() {
		fail(w, http.StatusForbidden, tg.ErrAdminLog)
		return
	}
	body, err := json.Marshal(page)
	if err != nil {
		// A page we could not serialise proves nothing about authority. It is
		// not a refusal, and the interface must not withdraw a control on it.
		fail(w, http.StatusBadGateway, tg.ErrAdminLog)
		return
	}
	// The owner can retire while the page is being serialised, so the gate is
	// checked again immediately before the write. An answer from an account that
	// is no longer current is not written, whatever the timeout says.
	if !current() {
		fail(w, http.StatusForbidden, tg.ErrAdminLog)
		return
	}
	if ctx.Err() != nil {
		// The owner is still the one asking, so this is a request that did not
		// finish: the interface retries with its control still in hand.
		fail(w, http.StatusServiceUnavailable, tg.ErrAdminLogRetryable)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(body)
}

// adminLogSentinel is the stable answer for a failure. The loader's error can be
// wrapped around core detail, so only one of the three sentinels is ever written
// to the page.
func adminLogSentinel(err error) error {
	switch {
	case errors.Is(err, tg.ErrAdminLogDenied):
		return tg.ErrAdminLogDenied
	case errors.Is(err, tg.ErrAdminLogRetryable):
		return tg.ErrAdminLogRetryable
	}
	return tg.ErrAdminLog
}

// adminLogStatus is the whole of what the interface needs to tell the three
// answers apart: a refusal it may retire a control on, a request that did not
// complete and should be retried with the control still in hand, and an answer
// that proves nothing, which the interface treats as unverified.
func adminLogStatus(err error) int {
	switch {
	case errors.Is(err, tg.ErrAdminLogDenied):
		return http.StatusForbidden
	case errors.Is(err, tg.ErrAdminLogRetryable):
		return http.StatusServiceUnavailable
	}
	return http.StatusBadGateway
}
