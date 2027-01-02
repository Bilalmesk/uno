package server

import (
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestReadContract(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	m := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, m, hub, nil)
	check := func(body string, status int) {
		t.Helper()
		r := httptest.NewRecorder()
		s.Handler().ServeHTTP(r, httptest.NewRequest("POST", "/api/read", strings.NewReader(body)))
		if r.Code != status || r.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("POST %s got %d %s, want %d", body, r.Code, r.Body, status)
		}
	}
	for _, body := range []string{
		`{"peer":"channel:4","max_id":12,"topic":1}`, `{"peer":"channel:4","max_id":12,"topic":0}`,
		`{"peer":"channel:4","max_id":12,"topic":null}`, `{"peer":"user:4","max_id":12,"topic":7}`,
		`{"peer":"channel:4","max_id":12,"topic":-1}`, `{"peer":"channel:4","max_id":12,"topic":2147483648}`,
		`{"peer":"channel:4","max_id":0}`, `{"peer":"channel:4","max_id":-1}`, `{"peer":"channel:4","max_id":1000000000000}`,
		`{"peer":"channel:04","max_id":4}`, `{"peer":"user:4","max_id":4} {}`, `{"peer":"user:4","max_id":4,"extra":true}`,
	} {
		check(body, 400)
	}
	const good = `{"peer":"channel:4","max_id":12}`
	const scoped = `{"peer":"channel:4","max_id":12,"topic":7}`
	check(scoped, 503)
	check(good, 503)
	if err := m.SetGhost(t.Context(), tg.GhostSettings{HideRead: true}); err != nil {
		t.Fatal(err)
	}
	check(good, 200)
	check(scoped, 200)
}
