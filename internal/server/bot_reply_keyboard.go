package server

import (
	"context"
	"net/http"
	"net/url"
	"time"

	"uno/internal/tg"
)

type botReplyKeyboardSource interface {
	ReplyKeyboard(context.Context, string) (*tg.ChatReplyKeyboard, error)
}

func (s *Server) handleBotReplyKeyboard(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Reply keyboard preview requires GET."})
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	peers := values["peer"]
	if err != nil || len(values) != 1 || len(peers) != 1 || !botCommandPeer(peers[0]) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "A direct bot peer is required."})
		return
	}
	unavailable := func() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Bot reply keyboard is unavailable."})
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if s.botReplyKeyboard == nil || ctx.Err() != nil {
		unavailable()
		return
	}
	got, err := s.botReplyKeyboard.ReplyKeyboard(ctx, peers[0])
	if err != nil || ctx.Err() != nil || !got.ValidFor(peers[0]) {
		unavailable()
		return
	}
	out := *got
	out.Rows = make([][]string, 0, len(got.Rows))
	for _, row := range got.Rows {
		out.Rows = append(out.Rows, append([]string{}, row...))
	}
	if got.Source != nil {
		source := *got.Source
		out.Source = &source
	}
	writeJSON(w, http.StatusOK, out)
}
