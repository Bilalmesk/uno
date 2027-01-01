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
// every ordinary slot full and both overflow slots empty, a request that is not
// that thumbnail - a full-media read, an autoplaying one, a forged duplicate
// parameter, an off-shape id - must be refused rather than taking a free slot,
// and the requests that were admitted must each settle exactly once.
//
// Everything here is written out rather than shared through helpers: this
// package cannot be compiled on the machine it was written on, so a helper's
// contract would be guessed from its name, and guessing wrong is what the last
// two red runs were.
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
	// The admitted requests run concurrently, so which one reaches the handler
	// first says nothing: each expected request has to arrive exactly once.
	arrivals := map[string]int{}
	awaitArrivals := func(want ...string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for _, name := range want {
			for arrivals[name] == 0 {
				if time.Now().After(deadline) {
					t.Fatalf("handler never saw %q; it saw %v", name, arrivals)
				}
				select {
				case got := <-started:
					arrivals[got]++
				case <-time.After(20 * time.Millisecond):
				}
			}
		}
	}
	// The collector returns every response it has seen, so an answer is found by
	// its id and never by its position.
	answers := []Response{}
	awaitID := func(id int64) Response {
		t.Helper()
		deadline := time.Now().Add(20 * time.Second)
		for {
			for _, r := range answers {
				if r.ID == id {
					return r
				}
			}
			if time.Now().After(deadline) {
				t.Fatalf("no answer for request %d; answers so far: %v", id, answers)
			}
			answers = out.wait(t, 1)
			time.Sleep(10 * time.Millisecond)
		}
	}

	// Eight avatars fill the ordinary pool. Both overflow slots stay empty for
	// the negative control below: with a slot free, a refusal would prove
	// nothing, because even a request that wrongly qualified would be admitted.
	for i := 1; i <= 8; i++ {
		send(i, fmt.Sprintf("/api/avatar-b64?peer=user:%d", i))
	}
	for i := 1; i <= 8; i++ {
		awaitArrivals(fmt.Sprintf("avatar peer=user:%d", i))
	}

	// Each of these is not a visible thumbnail, and both overflow slots are
	// free. Each must still be refused, and none may reach the handler.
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
	for _, r := range refused {
		if resp := awaitID(int64(r.id)); resp.Status != http.StatusServiceUnavailable {
			t.Fatalf("request %d took a slot it does not own: %+v", r.id, resp)
		}
	}
	// Nothing of theirs reached the handler: the refusals were decided at the
	// slot, not by the route answering badly afterwards.
	select {
	case extra := <-started:
		t.Fatalf("a request that is not a visible thumbnail reached the handler: %s", extra)
	default:
	}

	// Now the two visible thumbnails take the two overflow slots.
	send(10, "/api/media-b64?peer=channel:10&id=600&thumb=1")
	send(11, "/api/media-b64?peer=channel:10&id=601&thumb=1")
	awaitArrivals("media peer=channel:10&id=600&thumb=1", "media peer=channel:10&id=601&thumb=1")

	// With both of them held, a third visible thumbnail has nowhere to go: it is
	// refused rather than queued behind a slot it cannot have.
	send(18, "/api/media-b64?peer=channel:10&id=603&thumb=1")
	if resp := awaitID(18); resp.Status != http.StatusServiceUnavailable {
		t.Fatalf("a third thumbnail was admitted past two slots: %+v", resp)
	}

	// The admitted requests each settle exactly once, with their own answer.
	unblock()
	admitted := []int64{1, 2, 3, 4, 5, 6, 7, 8, 10, 11}
	for _, id := range admitted {
		if resp := awaitID(id); resp.Status != http.StatusOK || resp.Scope != scope {
			t.Fatalf("admitted request %d answered %+v", id, resp)
		}
	}
	counts := map[int64]int{}
	for _, resp := range out.wait(t, 1) {
		counts[resp.ID]++
	}
	for _, id := range admitted {
		if counts[id] != 1 {
			t.Fatalf("admitted request %d settled %d times: %v", id, counts[id], counts)
		}
	}
	for _, r := range refused {
		if counts[int64(r.id)] != 1 {
			t.Fatalf("refused request %d settled %d times: %v", r.id, counts[int64(r.id)], counts)
		}
	}
	if counts[18] != 1 {
		t.Fatalf("the third thumbnail settled %d times: %v", counts[18], counts)
	}
	if len(counts) != len(admitted)+len(refused)+1 {
		t.Fatalf("an answer arrived for a request that was never sent: %v", counts)
	}
}
