package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type fakeBotCommandSource func(context.Context, string) (*tg.ChatBotCommands, error)

func (f fakeBotCommandSource) BotCommands(ctx context.Context, peer string) (*tg.ChatBotCommands, error) {
	return f(ctx, peer)
}

func commandRoute(t *testing.T, source botCommandsSource, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	s := topicsServer(t, &fakeTopics{})
	if source != nil {
		s.botCommands = source
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, httptest.NewRequest(method, target, nil))
	return w
}

func TestDot33BotCommandsRouteAdmission(t *testing.T) {
	calls := 0
	fake := fakeBotCommandSource(func(context.Context, string) (*tg.ChatBotCommands, error) {
		calls++
		return nil, nil
	})
	for _, peer := range []string{"", "channel:7", "chat:7", "user:0", "user:-1", "user:07", "user:9223372036854775808", "user:%2B7", "user:7&peer=user:8", "user:7&extra=x", "%"} {
		w := commandRoute(t, fake, http.MethodGet, "/api/bot/commands?peer="+peer)
		if w.Code != http.StatusBadRequest || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("peer %q: %d %s", peer, w.Code, w.Body.String())
		}
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodHead} {
		w := commandRoute(t, fake, method, "/api/bot/commands?peer=user:7")
		if w.Code != http.StatusMethodNotAllowed {
			t.Fatalf("method %s: got %d", method, w.Code)
		}
	}
	if calls != 0 {
		t.Fatalf("invalid requests reached core: %d", calls)
	}
}

func TestDot33BotCommandsRouteProjection(t *testing.T) {
	for _, menu := range []string{"default", "commands", "web_app", "unsupported"} {
		t.Run(menu, func(t *testing.T) {
			fake := fakeBotCommandSource(func(ctx context.Context, key string) (*tg.ChatBotCommands, error) {
				if _, ok := ctx.Deadline(); !ok || key != "user:7" {
					t.Fatalf("deadline/peer not scoped: %q", key)
				}
				return &tg.ChatBotCommands{Peer: key, Menu: menu, Commands: []tg.ChatBotCommand{{Command: "help", Description: "بحث <label>"}}}, nil
			})
			w := commandRoute(t, fake, http.MethodGet, "/api/bot/commands?peer=user:7")
			var body map[string]json.RawMessage
			if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body) != 3 || string(body["peer"]) != "\"user:7\"" || string(body["menu"]) != "\""+menu+"\"" {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			var cmds []map[string]string
			if err := json.Unmarshal(body["commands"], &cmds); err != nil || len(cmds) != 1 || len(cmds[0]) != 2 || cmds[0]["command"] != "help" || cmds[0]["description"] != "بحث <label>" {
				t.Fatalf("projection: %s", w.Body.String())
			}
		})
	}
	fake := fakeBotCommandSource(func(context.Context, string) (*tg.ChatBotCommands, error) {
		return &tg.ChatBotCommands{Peer: "user:7", Menu: "default"}, nil
	})
	w := commandRoute(t, fake, http.MethodGet, "/api/bot/commands?peer=user:7")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"commands":[]`) {
		t.Fatalf("verified empty: %d %s", w.Code, w.Body.String())
	}
}

func TestDot33BotCommandsRouteUnavailable(t *testing.T) {
	// The real manager starts unsigned-in, with no network or session.
	w := commandRoute(t, nil, http.MethodGet, "/api/bot/commands?peer=user:7")
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("offline manager: %d %s", w.Code, w.Body.String())
	}
	for _, test := range []struct {
		name string
		got  *tg.ChatBotCommands
		err  error
	}{
		{"retired", nil, tg.ErrBotCommandsUnavailable},
		{"rpc", nil, errors.New("DUMMY private diagnostic")},
		{"nil", nil, nil},
		{"wrong peer", &tg.ChatBotCommands{Peer: "user:8", Menu: "default"}, nil},
		{"wrong menu", &tg.ChatBotCommands{Peer: "user:7", Menu: "launch"}, nil},
		{"overflow", &tg.ChatBotCommands{Peer: "user:7", Menu: "commands", Commands: make([]tg.ChatBotCommand, 101)}, nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			fake := fakeBotCommandSource(func(context.Context, string) (*tg.ChatBotCommands, error) {
				return test.got, test.err
			})
			w := commandRoute(t, fake, http.MethodGet, "/api/bot/commands?peer=user:7")
			if w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "DUMMY") || strings.Contains(w.Body.String(), "commands\"") {
				t.Fatalf("unavailable: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestDot33BotCommandsRouteCanceledLate(t *testing.T) {
	s := topicsServer(t, &fakeTopics{})
	ctx, cancel := context.WithCancel(t.Context())
	calls := 0
	s.botCommands = fakeBotCommandSource(func(context.Context, string) (*tg.ChatBotCommands, error) {
		calls++
		cancel()
		return &tg.ChatBotCommands{Peer: "user:7", Menu: "commands", Commands: []tg.ChatBotCommand{{Command: "help", Description: "late"}}}, nil
	})
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/bot/commands?peer=user:7", nil).WithContext(ctx))
		if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "late") {
			t.Fatalf("late response: %d %s", w.Code, w.Body.String())
		}
	}
	if calls != 1 {
		t.Fatalf("canceled request made core call: %d", calls)
	}
}
