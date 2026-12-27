package server

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"uno/internal/tg"
)

type botCommandsSource interface {
	BotCommands(context.Context, string) (*tg.ChatBotCommands, error)
}

func botCommandPeer(raw string) bool {
	id, err := strconv.ParseInt(strings.TrimPrefix(raw, "user:"), 10, 64)
	return err == nil && id > 0 && raw == "user:"+strconv.FormatInt(id, 10)
}

func (s *Server) handleBotCommands(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Bot commands require GET."})
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	peers := values["peer"]
	if err != nil || len(values) != 1 || len(peers) != 1 || !botCommandPeer(peers[0]) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "A direct bot peer is required."})
		return
	}
	unavailable := func() {
		// Do not pass raw RPC errors, bot identity or access details to the page.
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": tg.ErrBotCommandsUnavailable.Error()})
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if s.botCommands == nil || ctx.Err() != nil {
		unavailable()
		return
	}
	// The manager verifies the live peer and session before and after its RPC.
	got, err := s.botCommands.BotCommands(ctx, peers[0])
	if err != nil || ctx.Err() != nil || got == nil || got.Peer != peers[0] || len(got.Commands) > 100 {
		unavailable()
		return
	}
	switch got.Menu {
	case "default", "commands", "web_app", "unsupported":
	default:
		unavailable()
		return
	}
	// An empty verified list is deliberately distinct from an unavailable read.
	// Copy the projection: no launch URL or other authority crosses the route.
	out := *got
	out.Commands = append([]tg.ChatBotCommand{}, got.Commands...)
	writeJSON(w, http.StatusOK, out)
}
