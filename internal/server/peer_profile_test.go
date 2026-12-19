package server

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/accountset"
	"uno/internal/config"
	"uno/internal/ipc"
	"uno/internal/tg"
)

func TestPeerProfileHTTPMethodAndUnavailableState(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	s := New(config.Config{}, dir, nil, tg.New(dir, config.Config{}, nil, hub), hub, nil)
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/api/peer-profile", 400},
		{"GET", "/api/peer-profile?peer=user:02", 400},
		{"GET", "/api/peer-profile?peer=user:2&peer=user:3", 400},
		{"GET", "/api/peer-profile?peer=user:2", 404},
		{"POST", "/api/peer-profile?peer=user:2", 405},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.status || (tc.method == "GET" && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%s %s: status=%d cache=%s", tc.method, tc.path, w.Code, w.Header().Get("Cache-Control"))
		}
	}
}

func TestPeerProfileIPCUsesOnlyCurrentAccountScope(t *testing.T) {
	root := t.TempDir()
	hub := tg.NewHub()
	r, err := accountset.New(root, func(p accountset.Paths) (accountset.Instance, error) {
		name := "Second profile"
		phone := "+12025550199"
		if p.Dir == root {
			name, phone = "First profile", "+12025550101"
		} else if filepath.Base(filepath.Dir(p.Dir)) != "accounts" {
			t.Fatalf("unexpected profile root: %s", p.Dir)
		}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /api/peer-profile", func(w http.ResponseWriter, req *http.Request) {
			servePeerProfile(w, req, func(_ context.Context, peer string) (tg.PeerProfile, error) {
				if peer != "user:17" {
					return tg.PeerProfile{}, tg.ErrPeerProfileUnavailable
				}
				return tg.PeerProfile{Peer: peer, Kind: "user", Name: name, Phone: phone, Contact: true, Live: true}, nil
			})
		})
		mux.HandleFunc("GET /api/peer-profile/gifts", func(w http.ResponseWriter, req *http.Request) {
			serveProfileGifts(w, req, func(_ context.Context, key string) (tg.ProfileGiftPreview, error) {
				return tg.ProfileGiftPreview{Peer: key, Gifts: []tg.ProfileGiftTile{{Kind: "gift", Title: name + " gift"}}}, nil
			})
		})
		mux.HandleFunc("GET /api/scheduled", func(w http.ResponseWriter, req *http.Request) {
			serveScheduled(w, req, func(_ context.Context, key string) (tg.ScheduledHistory, error) {
				return tg.ScheduledHistory{Peer: key, Items: []tg.ScheduledItem{{Date: 1900000000, Preview: name + " queue"}}}, nil
			})
		})
		return accountset.Instance{Handler: mux, Hub: tg.NewHub(), Start: func(context.Context) {},
			Invalidate: func() {}, Retire: func() {}, Close: func() {}}, nil
	}, hub)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	input, write := io.Pipe()
	read, output := io.Pipe()
	defer write.Close()
	defer read.Close()
	go func() { _ = ipc.Serve(r, hub, input, output) }()
	enc, dec := json.NewEncoder(write), json.NewDecoder(bufio.NewReader(read))
	id := int64(0)
	request := func(method, path, scope string, body any, status int) ipc.Response {
		t.Helper()
		id++
		if err := enc.Encode(map[string]any{"id": id, "path": path, "method": method, "body": body, "account_scope": scope}); err != nil {
			t.Fatal(err)
		}
		for {
			var got ipc.Response
			if err := dec.Decode(&got); err != nil {
				t.Fatal(err)
			}
			if got.ID == 0 {
				continue // account switch events are not profile replies
			}
			if got.ID != id || got.Status != status || got.Scope != scope {
				t.Fatalf("wrong IPC response: %+v, want %d scope %q", got, status, scope)
			}
			return got
		}
	}
	snapshot := func() accountset.Snapshot {
		t.Helper()
		out := request("GET", "/api/accounts/bootstrap", "", nil, http.StatusOK)
		raw, _ := json.Marshal(out.Body)
		var decoded accountset.Snapshot
		if err := json.Unmarshal(raw, &decoded); err != nil || decoded.Scope == "" {
			t.Fatalf("invalid account snapshot: %s (%v)", raw, err)
		}
		return decoded
	}
	scheduledPath := "/api/scheduled?peer=user%3A17"
	checkQueue := func(scope, expected string) {
		t.Helper()
		out := request("GET", scheduledPath, scope, nil, http.StatusOK)
		raw, _ := json.Marshal(out.Body)
		var queue tg.ScheduledHistory
		if err := json.Unmarshal(raw, &queue); err != nil || len(queue.Items) != 1 || queue.Items[0].Preview != expected {
			t.Fatalf("wrong account queue: %s", raw)
		}
	}
	primary := snapshot()
	request("GET", scheduledPath, "", nil, http.StatusConflict)
	checkQueue(primary.Scope, "First profile queue")
	path := "/api/peer-profile?peer=user%3A17"
	get := func(scope, name, phone string) {
		t.Helper()
		out := request("GET", path, scope, nil, http.StatusOK)
		body, _ := json.Marshal(out.Body)
		var info tg.PeerProfile
		if err := json.Unmarshal(body, &info); err != nil || info.Name != name || info.Phone != phone || info.Peer != "user:17" {
			t.Fatalf("wrong scoped profile: %s", body)
		}
	}
	giftPath := "/api/peer-profile/gifts?peer=user%3A17"
	getGifts := func(scope, title string) {
		t.Helper()
		out := request("GET", giftPath, scope, nil, http.StatusOK)
		raw, _ := json.Marshal(out.Body)
		var preview tg.ProfileGiftPreview
		if err := json.Unmarshal(raw, &preview); err != nil || preview.Peer != "user:17" ||
			len(preview.Gifts) != 1 || preview.Gifts[0].Title != title {
			t.Fatalf("wrong scoped gift preview: %s", raw)
		}
	}
	request("GET", path, "", nil, http.StatusConflict)
	request("GET", giftPath, "", nil, http.StatusConflict)
	get(primary.Scope, "First profile", "+12025550101")
	getGifts(primary.Scope, "First profile gift")
	request("POST", "/api/accounts/select", primary.Scope, map[string]bool{"add": true}, http.StatusOK)
	other := snapshot()
	request("GET", scheduledPath, primary.Scope, nil, http.StatusConflict)
	checkQueue(other.Scope, "Second profile queue")
	out := request("GET", path, primary.Scope, nil, http.StatusConflict)
	body, _ := json.Marshal(out.Body)
	if strings.Contains(string(body), "1202555") {
		t.Fatalf("stale scope got private data: %s", body)
	}
	get(other.Scope, "Second profile", "+12025550199")
	retired := request("GET", giftPath, primary.Scope, nil, http.StatusConflict)
	retiredBody, _ := json.Marshal(retired.Body)
	if strings.Contains(string(retiredBody), "profile gift") {
		t.Fatalf("retired scope returned gift information: %s", retiredBody)
	}
	getGifts(other.Scope, "Second profile gift")
}
