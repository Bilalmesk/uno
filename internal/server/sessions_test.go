package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestAccountSessionsRouteRequiresARealSessionAndExactInput(t *testing.T) {
	h := New(config.Config{}, "", nil, &tg.Manager{}, nil, nil).Handler()
	for _, tc := range []struct {
		method, path, body string
		want               int
	}{
		{http.MethodGet, "/api/account/sessions", "", http.StatusUnauthorized},
		{http.MethodPost, "/api/account/sessions/end", `{}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7"}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"07","hash":"222"}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"abc"}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"0"}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"222","extra":1}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"222"}{}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"222"}`, http.StatusBadRequest},
		{http.MethodPost, "/api/account/sessions/end", `{"account_id":"7","hash":"222","generation":"g1"}`, http.StatusUnauthorized},
		{http.MethodPut, "/api/account/sessions", `{}`, http.StatusMethodNotAllowed},
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body)))
		if rec.Code != tc.want {
			t.Errorf("%s %s %q: got %d, want %d", tc.method, tc.path, tc.body, rec.Code, tc.want)
		}
	}
}

type fakeSessionsService struct {
	list          tg.AccountSessions
	listErr       error
	endErr        error
	endOK         bool
	endAccount    string
	endHash       string
	endGeneration string
}

func (f *fakeSessionsService) GetAccountSessions(context.Context) (tg.AccountSessions, error) {
	return f.list, f.listErr
}

func (f *fakeSessionsService) EndAccountSession(_ context.Context, account, hash, generation string) (bool, error) {
	f.endAccount, f.endHash, f.endGeneration = account, hash, generation
	return f.endOK, f.endErr
}

func TestAccountSessionsServeListAndEndWithTypedErrors(t *testing.T) {
	service := &fakeSessionsService{
		list: tg.AccountSessions{AccountID: "42", TTLDays: 180, Sessions: []tg.AccountSession{
			{Hash: "111", Current: true, DeviceModel: "Uno Desktop"},
			{Hash: "222", DeviceModel: "Pixel 9"},
		}},
	}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { serveSessions(w, r, service) })
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/account/sessions", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("list status: %d %s", rec.Code, rec.Body.String())
	}
	var got tg.AccountSessions
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.AccountID != "42" || len(got.Sessions) != 2 || !got.Sessions[0].Current {
		t.Fatalf("unexpected list body: %s (%v)", rec.Body.String(), err)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/account/sessions/end", strings.NewReader(`{"account_id":"42","hash":"222","generation":"g1"}`)))
	if rec.Code != http.StatusOK || service.endAccount != "42" || service.endHash != "222" || service.endGeneration != "g1" {
		t.Fatalf("end call: status %d, account %q hash %q, body %s", rec.Code, service.endAccount, service.endHash, rec.Body.String())
	}

	cases := []struct {
		err  error
		want int
		code string
	}{
		{tg.ErrSessionsNotConnected, http.StatusUnauthorized, "sessions_not_connected"},
		{tg.ErrSessionsAccountChanged, http.StatusConflict, "sessions_account_changed"},
		{tg.ErrSessionsUnknown, http.StatusConflict, "sessions_unknown"},
		{tg.ErrSessionsCurrent, http.StatusConflict, "sessions_current"},
		{errors.New("boom"), http.StatusBadGateway, "sessions_unavailable"},
	}
	for _, c := range cases {
		service.endErr = c.err
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/account/sessions/end", strings.NewReader(`{"account_id":"42","hash":"222","generation":"g1"}`)))
		if rec.Code != c.want || !strings.Contains(rec.Body.String(), `"code":"`+c.code+`"`) {
			t.Errorf("error %v: got %d %s, want %d %s", c.err, rec.Code, rec.Body.String(), c.want, c.code)
		}
	}
	service.endErr = nil
	service.listErr = tg.ErrSessionsNotConnected
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/account/sessions", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("list without session: got %d", rec.Code)
	}
}
