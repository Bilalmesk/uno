package server

import (
	"context"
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
