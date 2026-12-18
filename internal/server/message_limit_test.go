package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

// A message over Telegram's 4096-unit ceiling and a blank one are refused at
// the route with 400 before any Telegram call; the two routes agree.
func TestSendAndEditRefuseBlankAndOverlongText(t *testing.T) {
	h := New(config.Config{}, "", nil, &tg.Manager{}, nil, nil).Handler()
	tooLong := strings.Repeat("a", tg.MaxMessageTextUnits+1)
	atLimit := strings.Repeat("a", tg.MaxMessageTextUnits)
	for _, tc := range []struct {
		path, body string
		want       int
		wantCode   string
	}{
		{"/api/send", `{"peer":"user:1","text":""}`, http.StatusBadRequest, `"message is empty"`},
		{"/api/send", `{"peer":"user:1","text":"   "}`, http.StatusBadRequest, `"message is empty"`},
		{"/api/send", `{"peer":"user:1","text":"` + tooLong + `"}`, http.StatusBadRequest, `too long`},
		{"/api/edit", `{"peer":"user:1","id":5,"text":"   "}`, http.StatusBadRequest, `"Select a valid message`},
		{"/api/edit", `{"peer":"user:1","id":5,"text":"` + tooLong + `"}`, http.StatusBadRequest, `too long`},
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body)))
		if rec.Code != tc.want || !strings.Contains(rec.Body.String(), tc.wantCode) {
			t.Errorf("%s %d-char body: got %d %s, want %d containing %s", tc.path, len(tc.body), rec.Code, rec.Body.String(), tc.want, tc.wantCode)
		}
	}
	// At the limit the request passes validation and only fails later at the
	// Telegram call (no client here), so the status is not 400.
	for _, path := range []string{"/api/send", "/api/edit"} {
		body := `{"peer":"user:1","text":"` + atLimit + `"}`
		if path == "/api/edit" {
			body = `{"peer":"user:1","id":5,"text":"` + atLimit + `"}`
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader(body)))
		if rec.Code == http.StatusBadRequest {
			var out map[string]any
			_ = json.Unmarshal(rec.Body.Bytes(), &out)
			t.Errorf("%s at the exact limit must not be a validation 400: %v", path, out)
		}
	}
}
