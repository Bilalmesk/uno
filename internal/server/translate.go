package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"uno/internal/tg"
)

// translateSource is the core surface the translate route uses: Telegram's own
// translation for a handful of messages of one chat. A field on Server so the
// route's answer to an offline core or a refusal can be driven by a fake - both
// are sentences a person reads, and neither is worth guessing at.
type translateSource interface {
	TranslateMessages(ctx context.Context, peerKey string, ids []int, toLang string, sources map[int]tg.TranslateRevision) ([]string, error)
}

// maxTranslateIDs is what one request may carry. The core enforces the same
// ceiling; refusing here too keeps an oversized request from becoming a network
// call that comes back with nothing.
const maxTranslateIDs = 10

type translateBody struct {
	Peer    string                       `json:"peer"`
	IDs     []int                        `json:"ids"`
	ToLang  string                       `json:"to_lang"`
	Sources map[int]tg.TranslateRevision `json:"sources"`
}

// handleTranslate answers the translated text of the messages asked about, in
// the same order they were given. Nothing is stored: the page keeps what it
// shows, and asking again is one call to a service that costs nothing.
func (s *Server) handleTranslate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	var body translateBody
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(body.Peer) || len(body.IDs) == 0 || len(body.IDs) > maxTranslateIDs {
		fail(w, http.StatusBadRequest, errors.New("translation needs a chat, up to 10 messages and a language"))
		return
	}
	// The same message twice is one translation, not two: the ids are answered
	// in the order they first appear, which is the order the page draws them in.
	seen := make(map[int]bool, len(body.IDs))
	ids := make([]int, 0, len(body.IDs))
	for _, id := range body.IDs {
		if id <= 0 || id > 1<<31-1 {
			fail(w, http.StatusBadRequest, errors.New("translation needs real message ids"))
			return
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if err := tg.ValidateTranslateRevisions(ids, body.Sources); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if s.translate == nil {
		fail(w, http.StatusServiceUnavailable, tg.ErrTranslateOffline)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	texts, err := s.translate.TranslateMessages(ctx, strings.TrimSpace(body.Peer), ids, body.ToLang, body.Sources)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrTranslateSource):
			status = http.StatusConflict
		case errors.Is(err, tg.ErrTranslateOffline):
			status = http.StatusServiceUnavailable
		case errors.Is(err, tg.ErrTranslateTarget), errors.Is(err, tg.ErrTranslateEmpty), errors.Is(err, tg.ErrTranslateCount):
			status = http.StatusBadRequest
		}
		fail(w, status, err)
		return
	}
	if len(texts) != len(ids) {
		fail(w, http.StatusBadGateway, tg.ErrTranslatePartial)
		return
	}
	out := make(map[string]string, len(ids))
	for i, id := range ids {
		out[strconv.Itoa(id)] = texts[i]
	}
	writeJSON(w, http.StatusOK, map[string]any{"texts": out})
}
