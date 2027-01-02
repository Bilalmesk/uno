package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

func TestAdminLogBoundAtHandoff(t *testing.T) {
	const path = "/api/admin-log?peer=channel:72&account_id=9&filter=rights&before=9007199254741950"
	for _, tc := range []struct {
		suffix  string
		current bool
		code    int
	}{
		{"", true, 200}, {"", false, 403}, {"&peer=channel:3", true, 400}, {"&before=2", true, 400}, {"&account_id=9", true, 400}, {"&filter=all", true, 400},
	} {
		w := httptest.NewRecorder()
		called := false
		serveAdminLog(w, httptest.NewRequest(http.MethodGet, path+tc.suffix, nil), func(_ context.Context, account, key, filter string, before int64) (tg.AdminPage, func() bool, error) {
			called = true
			if account != "9" || key != "channel:72" || filter != "rights" || before != 9007199254741950 {
				t.Fatal("request mismatch")
			}
			return tg.AdminPage{Peer: key, Events: []tg.AdminEvent{{Actor: "Private"}}}, func() bool { return tc.current }, nil
		})
		if w.Code != tc.code || called != (tc.code != 400) || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "Private") != (tc.code == 200) {
			t.Fatalf("handoff failed for %+v: %d", tc, w.Code)
		}
	}
}

// The route is where the three answers become something the page can act on: a
// denial it may retire a control on, a request that did not complete which it
// should retry with the control in hand, and an answer that proves nothing.
// A loader's error can be wrapped around core detail. Only the stable sentinel
// reaches the page, so a refusal never carries what the core said about itself.
func TestAdminLogFailureBodyIsStable(t *testing.T) {
	const path = "/api/admin-log?peer=channel:72&account_id=9&filter=all"
	for _, tc := range []struct {
		name string
		err  error
		code int
	}{
		{"a wrapped denial", fmt.Errorf("core detail: hash 987: %w", tg.ErrAdminLogDenied), http.StatusForbidden},
		{"a wrapped retry", fmt.Errorf("core detail: hash 987: %w", tg.ErrAdminLogRetryable), http.StatusServiceUnavailable},
		{"a wrapped unknown", fmt.Errorf("core detail: hash 987: %w", tg.ErrAdminLog), http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
				func(context.Context, string, string, string, int64) (tg.AdminPage, func() bool, error) {
					return tg.AdminPage{}, nil, tc.err
				})
			body := w.Body.String()
			if w.Code != tc.code || strings.Contains(body, "hash") || strings.Contains(body, "987") || strings.Contains(body, "core detail") {
				t.Fatalf("%s: got %d %q", tc.name, w.Code, body)
			}
		})
	}
}

func TestAdminLogAnswersAreDistinct(t *testing.T) {
	const path = "/api/admin-log?peer=channel:72&account_id=9&filter=all"
	for _, tc := range []struct {
		name string
		err  error
		code int
	}{
		{"a denial is a refusal", tg.ErrAdminLogDenied, http.StatusForbidden},
		{"a request that did not complete is retryable", tg.ErrAdminLogRetryable, http.StatusServiceUnavailable},
		{"an answer that proves nothing is not a refusal", tg.ErrAdminLog, http.StatusBadGateway},
		{"an untyped failure is not a refusal", errors.New("boom"), http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
				func(context.Context, string, string, string, int64) (tg.AdminPage, func() bool, error) {
					return tg.AdminPage{}, nil, tc.err
				})
			if w.Code != tc.code {
				t.Fatalf("%s: got %d, want %d", tc.name, w.Code, tc.code)
			}
		})
	}
	// The handoff's own failures, which are not the loader's: a request that ran
	// out of time is a retry while the owner is still current, a withdrawal when
	// it is not, and a page for another peer is never this session's answer.
	for _, tc := range []struct {
		name    string
		page    tg.AdminPage
		current bool
		cancel  bool
		code    int
	}{
		{"a timeout with the owner still current is a retry", tg.AdminPage{}, true, true, http.StatusServiceUnavailable},
		{"a timeout with the owner gone is a withdrawal", tg.AdminPage{}, false, true, http.StatusForbidden},
		{"a page for another peer is a withdrawal", tg.AdminPage{Peer: "channel:3"}, true, false, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, path, nil)
			if tc.cancel {
				cancelled, cancel := context.WithCancel(req.Context())
				cancel()
				req = req.WithContext(cancelled)
			}
			serveAdminLog(w, req, func(_ context.Context, _, key, _ string, _ int64) (tg.AdminPage, func() bool, error) {
				page := tc.page
				if page.Peer == "" {
					page.Peer = key
				}
				return page, func() bool { return tc.current }, nil
			})
			if w.Code != tc.code {
				t.Fatalf("%s: got %d, want %d", tc.name, w.Code, tc.code)
			}
		})
	}
	// A failure that belongs to an owner which retires before the status is
	// written is a stale status, not a retry for whoever is current now. A
	// callback that is still current leaves the classification alone.
	for _, tc := range []struct {
		name    string
		err     error
		current func() bool
		code    int
	}{
		{"a retry whose owner retired is a withdrawal", tg.ErrAdminLogRetryable, func() bool { return false }, http.StatusForbidden},
		{"a denial whose owner retired is a withdrawal", tg.ErrAdminLogDenied, func() bool { return false }, http.StatusForbidden},
		{"an unknown whose owner retired is a withdrawal", tg.ErrAdminLog, func() bool { return false }, http.StatusForbidden},
		{"a retry whose owner is still current stays a retry", tg.ErrAdminLogRetryable, func() bool { return true }, http.StatusServiceUnavailable},
		{"an unknown whose owner is still current stays unverified", tg.ErrAdminLog, func() bool { return true }, http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
				func(context.Context, string, string, string, int64) (tg.AdminPage, func() bool, error) {
					return tg.AdminPage{}, tc.current, tc.err
				})
			if !tc.current() && !strings.Contains(w.Body.String(), tg.ErrAdminLog.Error()) {
				t.Fatalf("retired account exposed the previous outcome: %s", w.Body.String())
			}
			if w.Code != tc.code {
				t.Fatalf("%s: got %d, want %d", tc.name, w.Code, tc.code)
			}
		})
	}

	// The owner can retire between the pre-check and the write. The gate is
	// checked again immediately before the response, so an answer from an
	// account that is no longer current is never written.
	calls := 0
	w := httptest.NewRecorder()
	serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
		func(_ context.Context, _, key, _ string, _ int64) (tg.AdminPage, func() bool, error) {
			return tg.AdminPage{Peer: key, Events: []tg.AdminEvent{{Actor: "Private"}}},
				func() bool { calls++; return calls == 1 }, nil
		})
	if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "Private") {
		t.Fatalf("an owner that retired during the write got %d with body %q", w.Code, w.Body.String())
	}
	// The same call with an owner that stays current writes the page.
	w = httptest.NewRecorder()
	serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
		func(_ context.Context, _, key, _ string, _ int64) (tg.AdminPage, func() bool, error) {
			return tg.AdminPage{Peer: key, Events: []tg.AdminEvent{{Actor: "Private"}}}, func() bool { return true }, nil
		})
	if w.Code != http.StatusOK {
		t.Fatalf("a current owner got %d, want 200", w.Code)
	}

	// The positive control: the same route with a page answers 200, so the codes
	// above are the route's decision rather than the only thing it can return.
	w = httptest.NewRecorder()
	serveAdminLog(w, httptest.NewRequest(http.MethodGet, path, nil),
		func(_ context.Context, _, key, _ string, _ int64) (tg.AdminPage, func() bool, error) {
			return tg.AdminPage{Peer: key, Events: []tg.AdminEvent{}}, func() bool { return true }, nil
		})
	if w.Code != http.StatusOK {
		t.Fatalf("control: got %d, want 200", w.Code)
	}
}
