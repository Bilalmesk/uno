package server

import (
	"context"
	"encoding/json"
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
	if err != nil || page.Peer != peer || current == nil {
		fail(w, http.StatusForbidden, tg.ErrAdminLog)
		return
	}
	body, err := json.Marshal(page)
	if err != nil || ctx.Err() != nil || !current() {
		fail(w, http.StatusForbidden, tg.ErrAdminLog)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(body)
}
