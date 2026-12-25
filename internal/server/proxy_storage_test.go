package server

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestProxyUnreadableRouteReturnsErrorNotDirect(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(t.TempDir(), config.Config{}, st, hub)
	h := New(config.Config{}, "", st, mgr, hub, nil).Handler()
	if err := st.PutKV("proxy.v1", `{"enabled":null,"secret":"DUMMY_PRIVATE_MARKER"}`); err != nil {
		t.Fatal(err)
	}
	rec := call(t, h, http.MethodGet, "/api/proxy", "")
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "DUMMY_PRIVATE_MARKER") ||
		strings.Contains(rec.Body.String(), `"enabled":false`) {
		t.Fatal("unreadable proxy did not return a sanitized error")
	}
	rec = call(t, h, http.MethodPost, "/api/proxy", `{"enabled":false,"kind":"mtproxy","address":""}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"enabled":false`) {
		t.Fatal("explicit repair did not restore the disabled setting")
	}
}
