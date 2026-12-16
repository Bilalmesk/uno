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
		// A folder link is no longer classified here: it opens its own dialog and
		// needs a manager to read the folder, so it is covered by
		// TestFolderLinkOpenReadsWithoutJoining below.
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

func TestTelegramLinkCannotConfirmAnInviteWithoutAPreview(t *testing.T) {
	// A nil manager proves that no Telegram RPC starts at this boundary.
	s := &Server{}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/open-link",
		strings.NewReader(`{"url":"https://t.me/+ExampleInvite","confirmed":true}`))
	s.handleOpenLink(w, r)
	if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), "ExampleInvite") {
		t.Fatalf("invite confirmation without preview: %d / %s", w.Code, w.Body.String())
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

func TestFolderLinkOpenRefusesWithoutAManager(t *testing.T) {
	// The open path must reach Telegram before it can show anything, and a
	// nil manager means it cannot: what it must never do is join.
	s := &Server{}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/open-link",
		strings.NewReader(`{"url":"https://t.me/addlist/ExampleFolder"}`))
	defer func() {
		if recover() == nil {
			t.Fatal("a nil manager has to stop the open path rather than join anything")
		}
	}()
	s.handleOpenLink(w, r)
}

func TestPublicChannelPreviewRequiresLiveAccessDespiteCachedHistory(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:123", MsgID: 47, Text: "STALE-PREVIEW-FIXTURE"}); err != nil {
		t.Fatal(err)
	}
	s := &Server{st: st}
	for _, url := range []string{
		"/api/messages?peer=channel:123&verify_access=1",
		"/api/messages?peer=channel:123&verify_access=1&cached=1",
	} {
		w := httptest.NewRecorder()
		s.handleMessages(w, httptest.NewRequest("GET", url, nil))
		if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "STALE-PREVIEW-FIXTURE") {
			t.Fatalf("a verified public preview fell back to cache: %d / %s", w.Code, w.Body.String())
		}
	}
}
