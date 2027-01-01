package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleBanMembers(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	peer, account, mode := q.Get("peer"), q.Get("account_id"), q.Get("mode")
	if err != nil || len(q["account_id"]) != 1 || len(q["peer"]) != 1 || len(q["mode"]) != 1 || !validAccountID(account) || !validDialogActionPeer(peer) || !strings.HasPrefix(peer, "channel:") || (mode != "banned" && mode != "recent" && mode != "restrict") {
		fail(w, http.StatusBadRequest, tg.ErrBanUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	var defaults *tg.GroupDefaults
	if mode == "restrict" {
		defaults = &tg.GroupDefaults{}
	}
	rows, current, err := s.mgr.BanMembers(ctx, account, peer, mode == "banned", defaults)
	if err != nil || current == nil {
		fail(w, http.StatusForbidden, tg.ErrBanUnavailable)
		return
	}
	body, err := json.Marshal(map[string]any{"peer": peer, "mode": mode, "members": rows, "defaults": defaults})
	if err != nil || ctx.Err() != nil || !current() {
		fail(w, http.StatusConflict, tg.ErrBanUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(body)
}

type banDecision struct {
	account, peer, user, revision, action string
	hours                                 int
}

func readBanDecision(body io.Reader) (banDecision, bool) {
	var d banDecision
	var hours *int
	fields := map[string]any{"account_id": &d.account, "peer": &d.peer, "user": &d.user, "revision": &d.revision, "action": &d.action, "hours": &hours}
	if !readExactFields(body, fields) || hours == nil {
		return d, false
	}
	d.hours = *hours
	return d, validAccountID(d.account) && validDialogActionPeer(d.peer) && strings.HasPrefix(d.peer, "channel:") && validDialogActionPeer(d.user) && strings.HasPrefix(d.user, "user:") && d.revision != "" && tg.ValidBanDecision(d.action, d.hours)
}

func readRestriction(body io.Reader) (banDecision, []string, bool) {
	var d banDecision
	var deny []string
	ok := readExactFields(body, map[string]any{"account_id": &d.account, "peer": &d.peer, "user": &d.user, "revision": &d.revision, "hours": &d.hours, "deny": &deny})
	return d, deny, ok && adminEditIDs(d.account, d.peer, d.user) && d.revision != "" && d.hours > 0 && tg.ValidBanDecision("ban", d.hours) && len(deny) > 0 && len(deny) <= 19
}

func (s *Server) handleRestrictMember(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	d, deny, ok := readRestriction(http.MaxBytesReader(w, r.Body, 2048))
	if !ok {
		fail(w, http.StatusBadRequest, tg.ErrBanUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	until, err := s.mgr.RestrictMember(ctx, d.account, d.peer, d.user, d.revision, d.hours, deny)
	if err != nil || until <= 0 {
		fail(w, http.StatusConflict, tg.ErrBanUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"peer": d.peer, "user": d.user, "action": "restrict", "until": until})
}

func (s *Server) handleBanDecision(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	d, ok := readBanDecision(http.MaxBytesReader(w, r.Body, 2048))
	if !ok {
		fail(w, http.StatusBadRequest, tg.ErrBanUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	until, err := s.mgr.DecideMemberBan(ctx, d.account, d.peer, d.user, d.revision, d.action, d.hours)
	if err != nil {
		fail(w, http.StatusConflict, tg.ErrBanUnavailable)
		return
	}
	// until is the end the core asked Telegram for, in seconds, and 0 is a ban
	// with no end. The page says "accepted" and shows this, because an edit that
	// Telegram took is not the same claim as a state that was read back.
	writeJSON(w, http.StatusOK, map[string]any{"peer": d.peer, "user": d.user, "action": d.action, "until": until})
}
