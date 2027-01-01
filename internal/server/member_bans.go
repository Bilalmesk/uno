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
	if err != nil || len(q["account_id"]) != 1 || len(q["peer"]) != 1 || len(q["mode"]) != 1 || !validAccountID(account) || !validDialogActionPeer(peer) || !strings.HasPrefix(peer, "channel:") || (mode != "banned" && mode != "recent") {
		fail(w, http.StatusBadRequest, tg.ErrBanUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	rows, current, err := s.mgr.BanMembers(ctx, account, peer, mode == "banned")
	if err != nil || current == nil {
		fail(w, http.StatusForbidden, tg.ErrBanUnavailable)
		return
	}
	body, err := json.Marshal(map[string]any{"peer": peer, "mode": mode, "members": rows})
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
	dec := json.NewDecoder(body)
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return d, false
	}
	for dec.More() {
		key, err := dec.Token()
		name, ok := key.(string)
		if err != nil || !ok || fields[name] == nil || dec.Decode(fields[name]) != nil {
			return d, false
		}
		delete(fields, name)
	}
	if token, err := dec.Token(); err != nil || token != json.Delim('}') || dec.Decode(new(any)) != io.EOF || len(fields) != 0 || hours == nil {
		return d, false
	}
	d.hours = *hours
	return d, validAccountID(d.account) && validDialogActionPeer(d.peer) && strings.HasPrefix(d.peer, "channel:") && validDialogActionPeer(d.user) && strings.HasPrefix(d.user, "user:") && d.revision != "" && tg.ValidBanDecision(d.action, d.hours)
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
	if err := s.mgr.DecideMemberBan(ctx, d.account, d.peer, d.user, d.revision, d.action, d.hours); err != nil {
		fail(w, http.StatusConflict, tg.ErrBanUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"peer": d.peer, "user": d.user, "action": d.action})
}
