package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/store"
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

type strictOldestFixture struct {
	messageHistoryFixture
	oldestHistoryFixture
	rows        []store.Message
	refillError error
	refills     int
}

func (f *strictOldestFixture) Status() tg.Status { return f.oldestHistoryFixture.Status() }

func (f *strictOldestFixture) RefillOldestAnchor(_ context.Context, peer string, id int) ([]store.Message, error) {
	f.refills++
	if peer != "channel:9" || id != 316 {
		return nil, errors.New("wrong fixture anchor")
	}
	return f.rows, f.refillError
}

func TestOldestRefillCannotCertifyOfflineCache(t *testing.T) {
	const peer = "channel:9"
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 316, Text: "unverified cached anchor"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: 320, ReadInbox: 310, Unread: 10}); err != nil {
		t.Fatal(err)
	}
	s := New(config.Config{}, dir, st, nil, tg.NewHub(), nil)
	f := &strictOldestFixture{oldestHistoryFixture: oldestHistoryFixture{
		ready: true, result: tg.OldestAnchor{Kind: "candidate", ID: 316},
	}}
	discovery := httptest.NewRecorder()
	serveOldestHistory(discovery, httptest.NewRequest(http.MethodGet, "/api/messages/oldest?peer="+peer, nil), f)
	if discovery.Code != 200 || !strings.Contains(discovery.Body.String(), `"id":316`) {
		t.Fatalf("discovery fixture failed: %d %s", discovery.Code, discovery.Body.String())
	}
	request := func(extra string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.serveMessages(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&around=316"+extra, nil), f)
		return w
	}
	f.ready = false
	legacy := request("&refill=1") // unchanged caller behavior, not a live proof
	if legacy.Code != 200 || !strings.Contains(legacy.Body.String(), "unverified cached anchor") ||
		strings.Contains(legacy.Body.String(), "oldest_anchor_verified") {
		t.Fatalf("fixture must reproduce legacy offline fallback: %d %s", legacy.Code, legacy.Body.String())
	}
	if w := request("&oldest_refill=1"); w.Code != 503 || strings.Contains(w.Body.String(), "unverified cached anchor") || f.refills != 0 {
		t.Fatalf("OFFLINE_OLDEST returned cached anchor: %d %s", w.Code, w.Body.String())
	}
	f.ready = true
	for _, tc := range []struct {
		name   string
		rows   []store.Message
		err    error
		status int
	}{
		{"missing", nil, nil, 404},
		{"foreign", []store.Message{{PeerKey: "channel:10", MsgID: 316}}, nil, 404},
		{"hidden", []store.Message{{PeerKey: peer, MsgID: 316, Hidden: true}}, nil, 404},
		{"service", []store.Message{{PeerKey: peer, MsgID: 316, MediaKind: "service"}}, nil, 404},
		{"wait", nil, &tg.WaitError{D: 1500 * time.Millisecond}, 429},
		{"raw error", nil, errors.New("DUMMY_PRIVATE_UPSTREAM"), 503},
		{"live", []store.Message{{PeerKey: peer, MsgID: 316, Text: "fresh verified anchor"}}, nil, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.rows, f.refillError = tc.rows, tc.err
			w := request("&oldest_refill=1")
			if w.Code != tc.status || w.Header().Get("Cache-Control") != "no-store" ||
				strings.Contains(w.Body.String(), "unverified cached anchor") || strings.Contains(w.Body.String(), "DUMMY_PRIVATE_UPSTREAM") ||
				strings.Contains(w.Body.String(), `"oldest_anchor_verified":true`) != (tc.status == 200) {
				t.Fatalf("unexpected strict refill: %d %s", w.Code, w.Body.String())
			}
		})
	}
	if f.refills != 7 {
		t.Fatalf("wrong number of live calls: %d", f.refills)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].ReadInbox != 310 || rows[0].Unread != 10 {
		t.Fatalf("strict refill changed the read boundary: %+v %v", rows, err)
	}
}
