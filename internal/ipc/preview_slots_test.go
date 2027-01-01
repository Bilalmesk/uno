package ipc

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"
)

// The two overflow slots exist for the thumbnail a visible row asks for. With
// every ordinary slot full, a request that is not that thumbnail - a full-media
// read, an autoplaying one, a forged duplicate parameter, an off-shape id - must
// be refused rather than borrowing a slot, and the requests that were admitted
// must each settle exactly once.
func TestOnlyAVisibleThumbnailBorrowsAnOverflowSlot(t *testing.T) {
	const scope = "current"
	started := make(chan string, 32)
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/avatar-b64", func(w http.ResponseWriter, r *http.Request) {
		started <- "avatar " + r.URL.RawQuery
		<-release
		fmt.Fprint(w, `{"ok":true}`)
	})
	mux.HandleFunc("GET /api/media-b64", func(w http.ResponseWriter, r *http.Request) {
		started <- "media " + r.URL.RawQuery
		<-release
		fmt.Fprint(w, `{"ok":true}`)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `{}`) })
	in, out := start(t, mux)
	encoder := json.NewEncoder(in)
	send := func(id int, path string) {
		t.Helper()
		if err := encoder.Encode(Request{ID: int64(id), Method: http.MethodGet, Path: path, Scope: scope}); err != nil {
			t.Fatal(err)
		}
	}
	awaitStarted := func(want string) {
		t.Helper()
		select {
		case got := <-started:
			if got != want {
				t.Fatalf("handler saw %q, want %q", got, want)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("no request reached the handler for %q", want)
		}
	}

	// Eight avatars fill the ordinary pool.
	for i := 1; i <= 8; i++ {
		send(i, fmt.Sprintf("/api/avatar-b64?peer=user:%d", i))
	}
	for i := 1; i <= 8; i++ {
		awaitStarted(fmt.Sprintf("avatar peer=user:%d", i))
	}

	// Two visible thumbnails take the overflow slots.
	send(10, "/api/media-b64?peer=channel:10&id=600&thumb=1")
	send(11, "/api/media-b64?peer=channel:10&id=601&thumb=1")
	awaitStarted("media peer=channel:10&id=600&thumb=1")
	awaitStarted("media peer=channel:10&id=601&thumb=1")

	// Every slot is now taken. None of these is a visible thumbnail.
	refused := []struct {
		id   int
		path string
	}{
		{12, "/api/media-b64?peer=channel:10&id=602"},
		{13, "/api/media-b64?peer=channel:10&id=602&auto=1"},
		{14, "/api/media-b64?peer=channel:10&id=602&thumb=1&thumb=1"},
		{15, "/api/media-b64?peer=channel:10&id=602&thumb=1&size=full"},
		{16, "/api/media-b64?peer=channel:10&id=-1&thumb=1"},
		{17, "/api/media-b64?peer=channel:10&id=602&thumb=0"},
	}
	for _, r := range refused {
		send(r.id, r.path)
	}
	seen := map[int64]bool{}
	for _, resp := range out.wait(t, len(refused)) {
		if resp.Status != http.StatusServiceUnavailable {
			t.Fatalf("request %d was admitted into a slot it does not own: %+v", resp.ID, resp)
		}
		seen[resp.ID] = true
	}
	for _, r := range refused {
		if !seen[int64(r.id)] {
			t.Fatalf("no refusal for request %d", r.id)
		}
	}
	// Nothing of theirs reached the handler: the refusals were decided at the
	// slot, not by the route answering badly afterwards.
	select {
	case extra := <-started:
		t.Fatalf("a request that is not a visible thumbnail reached the handler: %s", extra)
	default:
	}

	// The admitted requests each settle exactly once, with their own answer.
	unblock()
	settled := map[int64]int{}
	for _, resp := range out.wait(t, 10) {
		settled[resp.ID]++
		if resp.Status != http.StatusOK || resp.Scope != scope {
			t.Fatalf("admitted request %d answered %+v", resp.ID, resp)
		}
	}
	for id := int64(1); id <= 11; id++ {
		if id == 9 {
			continue
		}
		if settled[id] != 1 {
			t.Fatalf("request %d settled %d times, want once: %v", id, settled[id], settled)
		}
	}
}
