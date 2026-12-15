package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestBotButtonRouteRejectsRawDataAndInactiveAccount(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	cfg := config.Config{}
	s := New(cfg, dir, nil, tg.New(dir, cfg, nil, hub), hub, nil)
	valid := `{"peer":"channel:9","msg_id":18,"row":0,"col":1,"proof":"` + strings.Repeat("a", 64) + `"}`
	withData := strings.TrimSuffix(valid, "}") + `,"data":"raw-data"}`
	for _, tc := range []struct {
		body string
		code int
	}{
		{withData, http.StatusBadRequest},
		{valid, http.StatusConflict},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/bot-button", strings.NewReader(tc.body)))
		if w.Code != tc.code {
			t.Errorf("got HTTP %d, want %d", w.Code, tc.code)
		}
	}
}
