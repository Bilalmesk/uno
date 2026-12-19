package server

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestScheduledHTTP(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	s := New(config.Config{}, dir, nil, tg.New(dir, config.Config{}, nil, hub), hub, nil)
	for _, tc := range []struct {
		method, query string
		code          int
	}{
		{"GET", "", 400}, {"GET", "peer=user:01", 400}, {"GET", "peer=chat:4&peer=user:1", 400}, {"GET", "peer=channel:7&hash=8", 400}, {"GET", "peer=user:4&%zz", 400}, {"GET", "peer=user:7", 502}, {"POST", "peer=user:4", 405},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(tc.method, "/api/scheduled?"+tc.query, nil))
		if w.Code != tc.code || (tc.method == "GET" && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%+v got %d", tc, w.Code)
		}
	}
	w := httptest.NewRecorder()
	serveScheduled(w, httptest.NewRequest("GET", "/api/scheduled?peer=user:4", nil), func(ctx context.Context, key string) (tg.ScheduledHistory, error) {
		if _, ok := ctx.Deadline(); !ok || key != "user:4" {
			t.Fatal("incorrect deadline or peer")
		}
		return tg.ScheduledHistory{Peer: "user:5", Items: []tg.ScheduledItem{{Preview: "unrelated"}}}, nil
	})
	if w.Code != 502 || strings.Contains(w.Body.String(), "unrelated") {
		t.Fatal(w.Body.String())
	}
}
