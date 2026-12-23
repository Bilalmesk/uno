package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestHistoryFailureLogOmitsPrivateIdentifiersAndRawError(t *testing.T) {
	const peer = "channel:987654321"
	const cursor = 7654321
	const upstream = "DUMMY_PRIVATE_HISTORY_483"
	for _, level := range []diag.Level{diag.LevelWarn, diag.LevelDebug} {
		t.Run(level.String(), func(t *testing.T) {
			old := diag.Current()
			diag.SetLevel(level)
			t.Cleanup(func() { diag.SetLevel(old) })
			for _, tc := range []struct {
				code string
				err  error
			}{
				{"deadline", fmt.Errorf("%s: %w", upstream, context.DeadlineExceeded)},
				{"flood_wait", fmt.Errorf("%s: %w", upstream, tgerr.New(420, "FLOOD_WAIT_30"))},
				{"retired", fmt.Errorf("%s: %w", upstream, tg.ErrHistoryRefillStale)},
				{"other", errors.New(upstream)},
			} {
				t.Run(tc.code, func(t *testing.T) {
					var logs bytes.Buffer
					writer := log.Writer()
					log.SetOutput(&logs)
					t.Cleanup(func() { log.SetOutput(writer) })
					_, handler := fixtureMessageHistoryHandler(t, []store.Message{
						{PeerKey: peer, MsgID: 5, Text: "synthetic cached row"},
					}, messageHistoryFixture{history: func(_ context.Context, key string, before, limit int) ([]store.Message, error) {
						if key != peer || before != cursor || limit != 50 {
							t.Fatal("wrong synthetic history scope")
						}
						return nil, tc.err
					}})
					w := httptest.NewRecorder()
					handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/messages?peer=%s&before=%d", peer, cursor), nil))
					if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "\"refresh_failed\":true") {
						t.Fatalf("history fallback changed: %d %s", w.Code, w.Body)
					}
					// The window decides between an error, a wait and silence on
					// this reason, so it has to travel with the fallback.
					if !strings.Contains(w.Body.String(), "\"refresh_reason\":\""+tc.code+"\"") {
						t.Fatalf("history fallback lost its reason %q: %d %s", tc.code, w.Code, w.Body)
					}
					got := logs.String()
					if !strings.Contains(got, "code="+tc.code) || !strings.Contains(got, "limit=50") || !strings.Contains(got, "state=ready") {
						t.Fatalf("safe diagnostic missing: %s", got)
					}
					for _, marker := range []string{peer, fmt.Sprint(cursor), upstream} {
						if strings.Contains(got, marker) {
							t.Fatalf("private diagnostic marker leaked: %q", marker)
						}
					}
				})
			}
		})
	}
}
