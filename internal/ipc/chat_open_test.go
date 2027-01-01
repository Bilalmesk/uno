package ipc

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"
)

func TestChatOpenRoutes(t *testing.T) {
	const root = "/api/messages?peer=user%3A1&limit=50"
	for _, tc := range []struct {
		query       string
		local, open bool
	}{
		{"&open=1", false, true},
		{"&open=1&cached=1", true, true},
		{"&around=123&open=1", true, true},
		{"&around=123&refill=1&open=1", false, true},
		{"&topic=40&open=1", false, true},
		{"&topic=40&around=123&refill=1&open=1", false, true},
		{"&refill=1&open=1", false, false},
		{"&around=0&refill=1&open=1", false, false},
		{"&around=123&refill=1&cached=1&open=1", false, false},
		{"&around=123&refill=1&linked=1&open=1", false, false},
		{"&around=123", false, false},
		{"&open=1&verify_access=1", false, false},
		{"&open=1&after=6", false, false},
		{"&open=1&linked=1", false, false},
		{"&open=1&peer=user%3A2", false, false},
	} {
		r := Request{Path: root + tc.query, Scope: "current", Body: json.RawMessage("null")}
		if local, open := chatOpen(r); local != tc.local || open != tc.open {
			t.Errorf("query %q local=%t open=%t", tc.query, local, open)
		}
	}
}

func TestChatOpenUnderPreviewLoad(t *testing.T) {
	const scope = "current"
	started := make(chan struct{}, 8)
	release := make(chan struct{})
	defer close(release)
	first, canceled := make(chan struct{}), make(chan struct{})
	finishOld := make(chan struct{})
	defer close(finishOld)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/media-b64", func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		<-release
	})
	mux.HandleFunc("GET /api/messages", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("peer") == "user:10" {
			close(first)
			select {
			case <-r.Context().Done():
				close(canceled)
			case <-release:
				return
			}
			<-finishOld
		}
		fmt.Fprint(w, `{"messages":[]}`)
	})
	in, out := start(t, mux)
	encoder := json.NewEncoder(in)
	send := func(id int, path, account string) {
		t.Helper()
		if err := encoder.Encode(Request{ID: int64(id), Path: path, Scope: account}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 8 {
		send(i+1, "/api/media-b64", scope)
	}
	for range 8 {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("previews did not start")
		}
	}
	const open = "/api/messages?open=1&peer=user:"
	send(10, open+"10&around=500&refill=1", scope)
	select {
	case <-first:
	case <-time.After(2 * time.Second):
		t.Fatal("chat open starved behind previews")
	}
	// Cached history must reach the reader without waiting for Telegram.
	send(11, open+"11&cached=1", scope)
	if r := out.wait(t, 1)[0]; r.ID != 11 || r.Status != 200 {
		t.Fatal(r)
	}
	// A stale profile or an unrelated page cannot retire the current read.
	send(12, open+"12", "other")
	send(13, open+"13&before=14", scope)
	send(14, "/api/messages?peer=user:14", scope)
	for _, r := range out.wait(t, 4)[1:4] {
		if r.Status != 503 {
			t.Fatal(r)
		}
	}
	select {
	case <-canceled:
		t.Fatal("unrelated read canceled the active chat")
	default:
	}
	send(15, open+"15&around=601&refill=1", scope)
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("the old Telegram request kept running")
	}
	for i := 16; i <= 50; i++ {
		send(i, open+fmt.Sprint(i)+"&around=700&refill=1", scope)
	}
	// Each superseded request gets exactly one response, even those that
	// never started. Only the newest open should occupy the waiting slot.
	seen := make(map[int64]bool)
	for _, r := range out.wait(t, 39)[4:39] {
		if r.ID < 15 || r.ID >= 50 || seen[r.ID] || r.Status != 409 || r.Scope != scope {
			t.Fatal(r)
		}
		seen[r.ID] = true
	}
	finishOld <- struct{}{}
	replies := out.wait(t, 41)
	if replies[39].ID != 10 || replies[39].Status != 409 || replies[40].ID != 50 || replies[40].Status != 200 {
		t.Fatal(replies[39:41])
	}
}

func TestVisibleChatControlsUnderLoad(t *testing.T) {
	started, release := make(chan struct{}, 8), make(chan struct{})
	defer close(release)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/avatar-b64", func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		<-release
		fmt.Fprint(w, `{"kind":"avatar"}`)
	})
	// Each control answers as itself, so a reply can only satisfy the request it
	// belongs to: a generic 200 from one route would let any of them stand in for
	// any other and the case would pass without proving the split.
	mux.HandleFunc("GET /api/pins", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"kind":"pins"}`)
	})
	mux.HandleFunc("POST /api/history/reload", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"kind":"reload"}`)
	})
	mux.HandleFunc("GET /api/media-b64", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"kind":"media"}`)
	})
	mux.HandleFunc("GET /api/messages", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"kind":"messages","messages":[]}`)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "{}")
	})
	in, out := start(t, mux)
	encoder := json.NewEncoder(in)
	send := func(id int, method, path string) {
		t.Helper()
		if err := encoder.Encode(Request{ID: int64(id), Method: method, Path: path, Scope: "current"}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 8 {
		send(i+1, "GET", "/api/avatar-b64")
	}
	for range 8 {
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("avatars not running")
		}
	}
	send(10, "GET", "/api/pins?peer=channel%3A10")
	send(11, "POST", "/api/history/reload")
	send(12, "GET", "/api/media-b64?peer=channel%3A10&id=600&thumb=1")
	send(13, "GET", "/api/messages?peer=channel%3A10&around=500&refill=1&open=1")
	// Each of the four answers exactly once, with its own body: a request that
	// borrowed another's slot would show up as a missing or doubled id here.
	kind := map[int64]string{10: "pins", 11: "reload", 12: "media", 13: "messages"}
	seen := map[int64]int{}
	for _, r := range out.wait(t, 4) {
		seen[r.ID]++
		if r.Status != 200 || r.Scope != "current" {
			t.Fatalf("answer for %d: %+v", r.ID, r)
		}
		want, ok := kind[r.ID]
		if !ok {
			t.Fatalf("an answer arrived for a request that was never sent: %+v", r)
		}
		var body struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(r.Body, &body); err != nil {
			t.Fatalf("answer for %d is not its own: %v (%s)", r.ID, err, r.Body)
		}
		if body.Kind != want {
			t.Fatalf("request %d answered as %q, want %q", r.ID, body.Kind, want)
		}
	}
	for id := range kind {
		if seen[id] != 1 {
			t.Fatalf("request %d settled %d times: %v", id, seen[id], seen)
		}
	}
}
