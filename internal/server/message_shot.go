package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"uno/internal/tg"
)

type shotSource interface {
	VerifyShotSources(context.Context, string, []int, map[int]tg.ShotRevision) (string, error)
}

type shotBody struct {
	Peer    string                  `json:"peer"`
	IDs     []int                   `json:"ids"`
	Sources map[int]tg.ShotRevision `json:"sources"`
}

// This route performs an exact read-only proof. It neither translates nor
// exports anything, and never treats an earlier proof as authorization.
func (s *Server) handleShotVerification(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	var body shotBody
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(body.Peer) || tg.ValidateShotRevisions(body.IDs, body.Sources) != nil {
		fail(w, http.StatusBadRequest, tg.ErrShotSource)
		return
	}
	if s.shot == nil {
		fail(w, http.StatusServiceUnavailable, tg.ErrShotSource)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	proof, err := s.shot.VerifyShotSources(ctx, strings.TrimSpace(body.Peer), body.IDs, body.Sources)
	if err != nil || proof == "" || ctx.Err() != nil {
		fail(w, http.StatusConflict, tg.ErrShotSource)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"proof": proof})
}
