package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"uno/internal/tg"
)

func (s *Server) handleBotIntro(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("peer")
	if key == "" {
		fail(w, http.StatusBadRequest, errors.New("peer is required"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	intro, err := s.mgr.BotIntro(ctx, key)
	if err != nil {
		fail(w, http.StatusBadGateway, errors.New("Could not check the bot with Telegram."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"intro": intro})
}

func (s *Server) handleBotStart(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Peer    string `json:"peer"`
		Attempt string `json:"attempt"`
		Linked  bool   `json:"linked"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 512)
	if err := decode(r, &request); err != nil || request.Peer == "" || len(request.Attempt) != 32 {
		fail(w, http.StatusBadRequest, errors.New("Open the bot preview and choose Start."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	start := s.mgr.StartPlainBot
	if request.Linked {
		start = s.mgr.StartLinkedBot
	}
	result, err := start(ctx, request.Peer, request.Attempt)
	if err != nil {
		if errors.Is(err, tg.ErrBotIntroStale) || errors.Is(err, tg.ErrBotStarting) {
			fail(w, http.StatusConflict, err)
		} else {
			fail(w, http.StatusBadGateway, errors.New("Could not confirm Start. Reload the conversation before trying again."))
		}
		return
	}
	writeJSON(w, http.StatusOK, result)
}
