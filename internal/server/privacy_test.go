package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestReadTimePrivacyRequiresAnExplicitChoiceAndSignedInAccount(t *testing.T) {
	h := New(config.Config{}, "", nil, &tg.Manager{}, nil, nil).Handler()
	for _, tc := range []struct {
		method, body string
		want         int
	}{
		{http.MethodGet, "", http.StatusUnauthorized},
		{http.MethodPut, `{"account_id":"7"}`, http.StatusBadRequest},
		{http.MethodPut, `{"account_id":"7","hide_read_time":null}`, http.StatusBadRequest},
		{http.MethodPut, `{"account_id":"","hide_read_time":false}`, http.StatusBadRequest},
		{http.MethodPut, `{"account_id":"7","hide_read_time":false}`, http.StatusUnauthorized},
		{http.MethodPost, `{"account_id":"7","hide_read_time":true}`, http.StatusMethodNotAllowed},
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(tc.method, "/api/privacy/read-time", strings.NewReader(tc.body)))
		if rec.Code != tc.want {
			t.Errorf("%s %q: got %d, want %d", tc.method, tc.body, rec.Code, tc.want)
		}
	}
}
