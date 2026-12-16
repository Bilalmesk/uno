package server

import (
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestDialogActionContractRejectsInvalidAndOfflineRequests(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, mgr, hub, nil)
	if err := st.UpsertPeer(store.Peer{Key: "user:4", ID: 4, Kind: store.KindUser}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: "user:4", Unread: 2, TopMessage: 8}); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		json string
		code int
	}{
		{`{"peer":"user:4","action":"nuke"}`, 400},
		{`{"peer":"user:4","action":"mark_read","max_id":0}`, 400},
		{`{"peer":"user:004","action":"archive"}`, 400},
		{`{"peer":"user:0","action":"archive"}`, 400},
		{`{"peer":"user:4","action":"archive"} {}`, 400},
		{`{"peer":"user:4","action":"archive"}` + strings.Repeat(" ", 1048), 400},
		{`{"peer":"user:5","action":"pin"}`, 404},
		{`{"peer":"user:4","action":"archive"}`, 503},
		{`{"peer":"user:4","action":"mute"}`, 503},
		{`{"peer":"user:4","action":"clear_history"}`, 503},
		{`{"peer":"user:4","action":"delete"}`, 503},
	}
	for _, c := range cases {
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("POST", "/api/dialog/action", strings.NewReader(c.json)))
		if r.Code != c.code || r.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("POST %q: %d %s; want %d no-store", c.json, r.Code, r.Body.String(), c.code)
		}
	}
	if err := mgr.SetGhost(t.Context(), tg.GhostSettings{HideRead: true}); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRecorder()
	s.mux.ServeHTTP(r, httptest.NewRequest("POST", "/api/dialog/action", strings.NewReader(`{"peer":"user:4","action":"mark_read"}`)))
	if r.Code != 200 || !strings.Contains(r.Body.String(), `"ok":true`) {
		t.Fatalf("Ghost read: %d %s", r.Code, r.Body.String())
	}
}
