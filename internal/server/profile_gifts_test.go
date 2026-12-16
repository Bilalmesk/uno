package server

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestProfileGiftsHTTPBoundaries(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	s := New(config.Config{}, dir, nil, tg.New(dir, config.Config{}, nil, hub), hub, nil)
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/api/peer-profile/gifts", 400},
		{"GET", "/api/peer-profile/gifts?peer=user:2&peer=user:3", 400},
		{"GET", "/api/peer-profile/gifts?peer=chat:3", 400},
		{"GET", "/api/peer-profile/gifts?peer=user:02", 400},
		{"GET", "/api/peer-profile/gifts?peer=user:2&include_hidden=true", 400},
		{"GET", "/api/peer-profile/gifts?peer=user:2&limit=900", 400},
		{"GET", "/api/peer-profile/gifts?peer=user:2", 502},
		{"POST", "/api/peer-profile/gifts?peer=user:2", 405},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.status || (tc.method == "GET" && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%s %s: status %d, cache %q", tc.method, tc.path, w.Code, w.Header().Get("Cache-Control"))
		}
	}
}

func TestProfileGiftsHTTPOnlyEmitsTypedCurrentPeerOrNeutralError(t *testing.T) {
	for _, tc := range []struct {
		title, peer string
		err         error
		status      int
	}{
		{"Displayed", "user:7", nil, 200}, {"Stale", "user:8", nil, 502},
		{"Ignored", "user:7", errors.New("PRIVATE-RAW-ERROR"), 502},
	} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/peer-profile/gifts?peer=user:7", nil)
		serveProfileGifts(w, req, func(ctx context.Context, key string) (tg.ProfileGiftPreview, error) {
			if key != "user:7" {
				t.Fatal("wrong peer")
			}
			if _, ok := ctx.Deadline(); !ok {
				t.Fatal("no preview deadline")
			}
			return tg.ProfileGiftPreview{Peer: tc.peer, Gifts: []tg.ProfileGiftTile{{Kind: "gift", Title: tc.title}}}, tc.err
		})
		if w.Code != tc.status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("wrong response %d %s", w.Code, w.Body.String())
		}
		if tc.status == 200 && strings.TrimSpace(w.Body.String()) != `{"peer":"user:7","gifts":[{"kind":"gift","title":"Displayed"}]}` {
			t.Fatalf("unexpected payload %s", w.Body.String())
		}
		if (tc.status != 200 && strings.Contains(w.Body.String(), tc.title)) || strings.Contains(w.Body.String(), "PRIVATE-RAW") {
			t.Fatalf("stale or private fields escaped: %s", w.Body.String())
		}
	}
}
