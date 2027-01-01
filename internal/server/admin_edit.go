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

func adminEditIDs(account, peer, user string) bool {
	return validAccountID(account) && validDialogActionPeer(peer) && strings.HasPrefix(peer, "channel:") && validDialogActionPeer(user) && strings.HasPrefix(user, "user:") && user != "user:"+account
}
func (s *Server) handleReviewAdmin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	account, peer, user := q.Get("account_id"), q.Get("peer"), q.Get("user")
	if err != nil || len(q["account_id"]) != 1 || len(q["peer"]) != 1 || len(q["user"]) != 1 || !adminEditIDs(account, peer, user) {
		fail(w, http.StatusBadRequest, tg.ErrAdminEdit)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	editor, current, err := s.mgr.ReviewAdmin(ctx, account, peer, user)
	if err != nil || current == nil {
		fail(w, http.StatusForbidden, tg.ErrAdminEdit)
		return
	}
	payload, err := json.Marshal(editor)
	if err != nil || ctx.Err() != nil || !current() {
		fail(w, http.StatusConflict, tg.ErrAdminEdit)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(payload)
}

type adminSubmission struct {
	account, peer, user, revision string
	change                        tg.AdminChange
}

func readAdminSubmission(body io.Reader) (adminSubmission, bool) {
	var d adminSubmission
	var rank *string
	if !readExactFields(body, map[string]any{
		"account_id": &d.account, "peer": &d.peer, "user": &d.user, "revision": &d.revision,
		"action": &d.change.Action, "rank": &rank, "rights": &d.change.Rights,
	}) || rank == nil || d.change.Rights == nil || !adminEditIDs(d.account, d.peer, d.user) || d.revision == "" {
		return d, false
	}
	d.change.Rank = *rank
	return d, (d.change.Action == "save" && len(d.change.Rights) > 0) || (d.change.Action == "dismiss" && *rank == "" && len(d.change.Rights) == 0)
}
func (s *Server) handleEditAdmin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	d, ok := readAdminSubmission(http.MaxBytesReader(w, r.Body, 4096))
	if !ok {
		fail(w, http.StatusBadRequest, tg.ErrAdminEdit)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.EditAdmin(ctx, d.account, d.peer, d.user, d.revision, d.change); err != nil {
		fail(w, http.StatusConflict, tg.ErrAdminEdit)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"peer": d.peer, "user": d.user, "action": d.change.Action})
}
