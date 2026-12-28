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

type fakeBotReplyKeyboardSource func(context.Context, string) (*tg.ChatReplyKeyboard, error)

func (f fakeBotReplyKeyboardSource) ReplyKeyboard(ctx context.Context, peer string) (*tg.ChatReplyKeyboard, error) {
	return f(ctx, peer)
}

func replyKeyboardRoute(t *testing.T, source botReplyKeyboardSource, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	s := topicsServer(t, &fakeTopics{})
	if source != nil {
		s.botReplyKeyboard = source
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, httptest.NewRequest(method, target, nil))
	return w
}

func TestReplyKeyboardPreviewRouteAdmission(t *testing.T) {
	calls := 0
	fake := fakeBotReplyKeyboardSource(func(context.Context, string) (*tg.ChatReplyKeyboard, error) {
		calls++
		return nil, nil
	})
	for _, peer := range []string{"", "channel:7", "chat:7", "user:0", "user:-1", "user:07", "user:9223372036854775808", "user:%2B7", "user:7&peer=user:8", "user:7&extra=x", "%"} {
		w := replyKeyboardRoute(t, fake, http.MethodGet, "/api/bot/reply-keyboard?peer="+peer)
		if w.Code != http.StatusBadRequest || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("peer %q: %d %s", peer, w.Code, w.Body.String())
		}
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodHead} {
		w := replyKeyboardRoute(t, fake, method, "/api/bot/reply-keyboard?peer=user:7")
		if w.Code != http.StatusMethodNotAllowed {
			t.Fatalf("method %s: got %d", method, w.Code)
		}
	}
	if calls != 0 {
		t.Fatalf("invalid requests reached core: %d", calls)
	}
}

func TestReplyKeyboardPreviewRouteProjection(t *testing.T) {
	for _, state := range []string{"active", "hidden", "force_reply", "unsupported", "unknown", "absent"} {
		t.Run(state, func(t *testing.T) {
			fake := fakeBotReplyKeyboardSource(func(ctx context.Context, key string) (*tg.ChatReplyKeyboard, error) {
				if _, ok := ctx.Deadline(); !ok || key != "user:7" {
					t.Fatalf("deadline/peer not scoped: %q", key)
				}
				out := &tg.ChatReplyKeyboard{Peer: key, State: state}
				if state != "unknown" && state != "absent" {
					out.Source = &tg.ChatReplyKeyboardSource{MessageID: 30, Date: 100, EditDate: 110}
				}
				if state == "active" {
					out.Rows = [][]string{{"بحث <label>"}}
				}
				return out, nil
			})
			w := replyKeyboardRoute(t, fake, http.MethodGet, "/api/bot/reply-keyboard?peer=user:7")
			var body map[string]json.RawMessage
			if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" ||
				json.Unmarshal(w.Body.Bytes(), &body) != nil || string(body["peer"]) != `"user:7"` ||
				string(body["state"]) != `"`+state+`"` || (len(body) != 3 && len(body) != 4) {
				t.Fatalf("projection: %d %s", w.Code, w.Body.String())
			}
			if state == "active" {
				if string(body["source"]) != `{"message_id":30,"date":100,"edit_date":110}` {
					t.Fatalf("source revision: %s", body["source"])
				}
				var rows [][]string
				if json.Unmarshal(body["rows"], &rows) != nil || len(rows) != 1 || len(rows[0]) != 1 || rows[0][0] != "بحث <label>" {
					t.Fatalf("labels: %s", body["rows"])
				}
			} else if string(body["rows"]) != "[]" {
				t.Fatalf("nonactive rows: %s", body["rows"])
			}
		})
	}
}

func TestReplyKeyboardPreviewRouteUnavailable(t *testing.T) {
	w := replyKeyboardRoute(t, nil, http.MethodGet, "/api/bot/reply-keyboard?peer=user:7")
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("offline manager: %d %s", w.Code, w.Body.String())
	}
	source := &tg.ChatReplyKeyboardSource{MessageID: 30, Date: 100, EditDate: 110}
	for _, tc := range []struct {
		name string
		out  *tg.ChatReplyKeyboard
		err  error
	}{
		{"rpc", nil, errors.New("DUMMY private")},
		{"nil", nil, nil},
		{"foreign", &tg.ChatReplyKeyboard{Peer: "user:8", State: "unknown"}, nil},
		{"state", &tg.ChatReplyKeyboard{Peer: "user:7", State: "launch"}, nil},
		{"missing source", &tg.ChatReplyKeyboard{Peer: "user:7", State: "active", Rows: [][]string{{"Help"}}}, nil},
		{"source in unknown", &tg.ChatReplyKeyboard{Peer: "user:7", State: "unknown", Source: source}, nil},
		{"hidden labels", &tg.ChatReplyKeyboard{Peer: "user:7", State: "hidden", Source: source, Rows: [][]string{{"Help"}}}, nil},
		{"revision", &tg.ChatReplyKeyboard{Peer: "user:7", State: "active", Source: &tg.ChatReplyKeyboardSource{MessageID: 30, Date: 100, EditDate: 90}, Rows: [][]string{{"Help"}}}, nil},
		{"control", &tg.ChatReplyKeyboard{Peer: "user:7", State: "active", Source: source, Rows: [][]string{{"a\n"}}}, nil},
		{"overflow", &tg.ChatReplyKeyboard{Peer: "user:7", State: "active", Source: source, Rows: make([][]string, 13)}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake := fakeBotReplyKeyboardSource(func(context.Context, string) (*tg.ChatReplyKeyboard, error) { return tc.out, tc.err })
			w := replyKeyboardRoute(t, fake, http.MethodGet, "/api/bot/reply-keyboard?peer=user:7")
			if w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "DUMMY") {
				t.Fatalf("unavailable: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestReplyKeyboardPreviewRouteCanceledLate(t *testing.T) {
	s := topicsServer(t, &fakeTopics{})
	ctx, cancel := context.WithCancel(t.Context())
	calls := 0
	s.botReplyKeyboard = fakeBotReplyKeyboardSource(func(context.Context, string) (*tg.ChatReplyKeyboard, error) {
		calls++
		cancel()
		return &tg.ChatReplyKeyboard{Peer: "user:7", State: "active", Source: &tg.ChatReplyKeyboardSource{MessageID: 30, Date: 100}, Rows: [][]string{{"late"}}}, nil
	})
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/bot/reply-keyboard?peer=user:7", nil).WithContext(ctx))
		if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "late") {
			t.Fatalf("late response: %d %s", w.Code, w.Body.String())
		}
	}
	if calls != 1 {
		t.Fatalf("canceled request made core call: %d", calls)
	}
}
