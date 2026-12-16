package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/store"
)

func TestTelegramLinkRoutingOnlyRunsActionsAfterConfirmation(t *testing.T) {
	// Intentionally nil manager: these responses are classification only,
	// and must not start RPCs, join a chat, or install anything.
	s := &Server{}
	for _, tc := range []struct{ url, kind, action string }{
		{"https://example.org/channel", "external", ""},
		{"tg://proxy?server=example.org", "unsupported", ""},
		{"https://t.me/example_bot?startgroup=foo", "unsupported", ""},
		{"https://t.me/+ExampleInvite", "confirm", "join_chat"},
		{"https://t.me/addlist/ExampleFolder", "confirm", "join_folder"},
		{"https://t.me/addstickers/ExampleSet", "confirm", "install_pack"},
	} {
		raw, err := json.Marshal(map[string]string{"url": tc.url})
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/api/open-link", strings.NewReader(string(raw)))
		s.handleOpenLink(w, r)
		var result struct{ Kind, Action string }
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != 200 ||
			result.Kind != tc.kind || result.Action != tc.action {
			t.Errorf("%s: status %d / %s, want %s / %s", tc.url, w.Code, w.Body.String(), tc.kind, tc.action)
		}
	}
}

func TestPrivateLinkedPostRequiresLiveAccessEvenWhenCached(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:123", MsgID: 47, Text: "fixture"}); err != nil {
		t.Fatal(err)
	}
	s := &Server{st: st}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/api/messages?peer=channel:123&around=47&linked=1&verify_access=1", nil)
	s.handleMessages(w, r)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("private linked post: %d / %s", w.Code, w.Body.String())
	}
}

// The folder-link endpoints are strict: anything that is not a Telegram folder
// link is refused before the manager is reached, and a join request with an
// unreasonable number of peers is refused rather than sent.
func TestFolderLinkEndpointsRefuseNonFolderLinksAndOversizedJoins(t *testing.T) {
	s := &Server{}
	for _, raw := range []string{"", "https://example.org/x", "https://t.me/durov", "https://t.me/+AbCdEf123"} {
		body, err := json.Marshal(map[string]any{"url": raw})
		if err != nil {
			t.Fatal(err)
		}
		for name, handler := range map[string]http.HandlerFunc{
			"preview": s.handleFolderLinkPreview, "join": s.handleFolderLinkJoin,
		} {
			w := httptest.NewRecorder()
			r := httptest.NewRequest(http.MethodPost, "/api/folder-link/"+name, strings.NewReader(string(body)))
			handler(w, r)
			if w.Code != http.StatusBadRequest {
				t.Errorf("%s %q: status %d / %s, want 400", name, raw, w.Code, w.Body.String())
			}
		}
	}
	peers := make([]string, 501)
	body, err := json.Marshal(map[string]any{"url": "https://t.me/addlist/-FWtNsU5Ys44MTI1", "peers": peers})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/folder-link/join", strings.NewReader(string(body)))
	s.handleFolderLinkJoin(w, r)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("oversized join: status %d / %s, want 400", w.Code, w.Body.String())
	}
}
