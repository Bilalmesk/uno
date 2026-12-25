package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"uno/internal/tg"
)

type oldestHistoryFixture struct {
	ready  bool
	result tg.OldestAnchor
	err    error
	calls  int
	peer   string
}

func (f *oldestHistoryFixture) Status() tg.Status {
	if f.ready {
		return tg.Status{State: tg.StateReady}
	}
	return tg.Status{}
}

func (f *oldestHistoryFixture) DiscoverOldestAnchor(ctx context.Context, peer string) (tg.OldestAnchor, error) {
	f.calls++
	f.peer = peer
	if _, ok := ctx.Deadline(); !ok {
		return tg.OldestAnchor{}, errors.New("missing bounded deadline")
	}
	return f.result, f.err
}

func TestOldestHistoryRouteNeverFallsBackToCache(t *testing.T) {
	for _, tc := range []struct {
		name   string
		peer   string
		ready  bool
		result tg.OldestAnchor
		err    error
		status int
		code   string
		calls  int
	}{
		{"missing", "", true, tg.OldestAnchor{}, nil, 400, "oldest_bad_peer", 0},
		{"noncanonical", "chat:0003", true, tg.OldestAnchor{}, nil, 400, "oldest_bad_peer", 0},
		{"negative", "user:-3", true, tg.OldestAnchor{}, nil, 400, "oldest_bad_peer", 0},
		{"offline", "channel:9", false, tg.OldestAnchor{}, nil, 503, "oldest_unavailable", 0},
		{"candidate", "channel:9", true, tg.OldestAnchor{Kind: "candidate", ID: 8102}, nil, 200, "", 1},
		{"unconfirmed", "user:7", true, tg.OldestAnchor{Kind: "unconfirmed"}, nil, 200, "", 1},
		{"service", "chat:3", true, tg.OldestAnchor{Kind: "service-boundary"}, nil, 200, "", 1},
		{"opaque error", "user:7", true, tg.OldestAnchor{}, errors.New("DUMMY_PRIVATE_UPSTREAM"), 503, "oldest_unavailable", 1},
		{"flood", "channel:9", true, tg.OldestAnchor{}, &tg.WaitError{D: 1500 * time.Millisecond}, 429, "oldest_wait", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &oldestHistoryFixture{ready: tc.ready, result: tc.result, err: tc.err}
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/api/messages/oldest?peer="+tc.peer, nil)
			serveOldestHistory(w, req, f)
			if w.Code != tc.status || f.calls != tc.calls || (f.calls != 0 && f.peer != tc.peer) ||
				w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "DUMMY_PRIVATE_UPSTREAM") {
				t.Fatalf("unexpected route response: %d calls=%d body=%s", w.Code, f.calls, w.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if tc.code != "" {
				if body["code"] != tc.code || body["id"] != nil {
					t.Fatalf("error response: %v", body)
				}
			} else if body["kind"] != tc.result.Kind ||
				(tc.result.ID != 0 && body["id"] != float64(tc.result.ID)) ||
				(tc.result.ID == 0 && body["id"] != nil) {
				t.Fatalf("unexpected anchor: %v", body)
			}
			if tc.status == 429 && body["retry_after"] != float64(2) {
				t.Fatalf("incorrect wait: %v", body)
			}
		})
	}
}
