package server

import (
	"context"
	"net/http"
	"strings"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleProfileGifts(w http.ResponseWriter, r *http.Request) {
	serveProfileGifts(w, r, s.mgr.ChatProfileGifts)
}

func serveProfileGifts(w http.ResponseWriter, r *http.Request, load func(context.Context, string) (tg.ProfileGiftPreview, error)) {
	w.Header().Set("Cache-Control", "no-store")
	query := r.URL.Query()
	values := query["peer"]
	if len(query) != 1 || len(values) != 1 || !validDialogActionPeer(values[0]) ||
		(!strings.HasPrefix(values[0], "user:") && !strings.HasPrefix(values[0], "channel:")) {
		fail(w, http.StatusBadRequest, tg.ErrProfileGiftsUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	defer cancel()
	out, err := load(ctx, values[0])
	if err != nil || out.Peer != values[0] || out.Gifts == nil || ctx.Err() != nil {
		fail(w, http.StatusBadGateway, tg.ErrProfileGiftsUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
