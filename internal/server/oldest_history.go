package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"uno/internal/store"
	"uno/internal/tg"
)

type oldestHistorySource interface {
	Status() tg.Status
	DiscoverOldestAnchor(context.Context, string) (tg.OldestAnchor, error)
}

func (s *Server) handleOldestHistory(w http.ResponseWriter, r *http.Request) {
	var source oldestHistorySource
	if s.mgr != nil {
		source = s.mgr
	}
	serveOldestHistory(w, r, source)
}

func serveOldestHistory(w http.ResponseWriter, r *http.Request, source oldestHistorySource) {
	w.Header().Set("Cache-Control", "no-store")
	peer := r.URL.Query().Get("peer")
	kind, rawID, ok := strings.Cut(peer, ":")
	id, err := strconv.ParseInt(rawID, 10, 64)
	if !ok || (kind != "user" && kind != "chat" && kind != "channel") || err != nil || id <= 0 || strconv.FormatInt(id, 10) != rawID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "oldest_bad_peer"})
		return
	}
	if source == nil || source.Status().State != tg.StateReady {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	result, err := source.DiscoverOldestAnchor(ctx, peer)
	if err != nil {
		var wait *tg.WaitError
		if errors.As(err, &wait) && wait.D > 0 {
			seconds := int64(wait.D / time.Second)
			if wait.D%time.Second != 0 {
				seconds++
			}
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"code": "oldest_wait", "retry_after": seconds})
			return
		}
		// Raw transport errors can include account/connection details.
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		return
	}
	if ctx.Err() != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

type oldestRefillSource interface {
	RefillOldestAnchor(context.Context, string, int) ([]store.Message, error)
}

// strictOldestRefill is deliberately separate from normal unread/link
// refill: those callers retain their existing cached fallback behavior.
func strictOldestRefill(w http.ResponseWriter, r *http.Request, history messageHistorySource, peer string, id int) ([]store.Message, bool) {
	w.Header().Set("Cache-Control", "no-store")
	source, ok := history.(oldestRefillSource)
	if !ok || history.Status().State != tg.StateReady {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		return nil, false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	rows, err := source.RefillOldestAnchor(ctx, peer, id)
	if err != nil {
		var wait *tg.WaitError
		if errors.As(err, &wait) && wait.D > 0 {
			seconds := int64(wait.D / time.Second)
			if wait.D%time.Second != 0 {
				seconds++
			}
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"code": "oldest_wait", "retry_after": seconds})
		} else {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		}
		return nil, false
	}
	if ctx.Err() != nil || history.Status().State != tg.StateReady {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"code": "oldest_unavailable"})
		return nil, false
	}
	for _, row := range rows {
		if row.PeerKey == peer && row.MsgID == id && !row.Hidden && !row.Deleted && row.MediaKind != "service" {
			return rows, true
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]string{"code": "oldest_unconfirmed"})
	return nil, false
}
