package server

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCallReminderRequiresExplicitChoice(t *testing.T) {
	prefix := `{"account_id":"90","peer":"channel:6","revision":"` + strings.Repeat("a", 64) + `"`
	calls := 0
	for _, tail := range []string{`}`, `,"subscribed":null}`, `,"subscribed":false,"subscribed":true}`, `,"subscribed":false,"call":1}`, `,"subscribed":false}{}`, `,"subscribed":false}`} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/api/peer-profile/call-reminder", strings.NewReader(prefix+tail))
		serveCallReminder(w, r, func(_ context.Context, a, p, rev string, want bool) error {
			calls++
			if a != "90" || p != "channel:6" || rev != strings.Repeat("a", 64) || want {
				t.Fatal("wrong account, call or direction")
			}
			return nil
		})
		expected := 400
		if tail == `,"subscribed":false}` {
			expected = 200
		}
		if w.Code != expected || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d", tail, w.Code)
		}
	}
	if calls != 1 {
		t.Fatal("unexpected number of writes")
	}
}
