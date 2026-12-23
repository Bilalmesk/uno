package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/ipc"
	"uno/internal/store"
	"uno/internal/tg"
)

// syncServer is a server whose chat-list walk the test controls: the first
// refresh holds the walk until release is closed, and every refresh that
// arrives while it is held is refused the way the manager refuses one - at
// once, from the cache. The refusal itself is proved against the real manager
// in internal/tg; this fixture is about what the pipe does with it.
func syncServer(t *testing.T, seedDialogs bool) (*Server, chan struct{}, chan struct{}, *atomic.Int64) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if seedDialogs {
		for _, p := range []store.Peer{
			{Key: "user:1", Kind: store.KindUser, ID: 1, Title: "Karim"},
			{Key: "chat:3", Kind: store.KindChat, ID: 3, Title: "Build crew"},
		} {
			if err := st.UpsertPeer(p); err != nil {
				t.Fatal(err)
			}
		}
		for _, d := range []store.Dialog{
			{PeerKey: "user:1", TopMessage: 20},
			{PeerKey: "chat:3", TopMessage: 21},
		} {
			if err := st.UpsertDialog(d); err != nil {
				t.Fatal(err)
			}
		}
	}
	hub := tg.NewHub()
	s := &Server{st: st, mgr: tg.New(t.TempDir(), config.Config{}, st, hub), hub: hub}
	walking := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int64
	s.dialogSync = func(context.Context) error {
		if calls.Add(1) == 1 {
			close(walking)
			<-release
			return nil
		}
		return tg.ErrDialogSyncBusy
	}
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	return s, walking, release, &calls
}

// A held chat-list walk must not take the pipe with it. Refreshes used to queue
// behind the walk while each held one of the eight IPC slots, so a burst of them
// was the whole pool and an unrelated cached read - one that needs nothing from
// Telegram - was refused as "busy". That is a window that hangs from the
// reader's side. The burst answers from the cache now, and the read is answered
// while the walk is still running.
func TestARefreshBurstDoesNotStarveACachedRead(t *testing.T) {
	s, walking, release, _ := syncServer(t, true)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/sync", s.handleSync)
	mux.HandleFunc("GET /api/dialogs", s.handleDialogs)

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	defer inW.Close()
	defer outR.Close()
	go func() {
		_ = ipc.Serve(mux, s.hub, inR, outW)
		_ = outW.Close()
	}()
	enc := json.NewEncoder(inW)
	send := func(id int64, method, path string) {
		t.Helper()
		if err := enc.Encode(ipc.Request{ID: id, Method: method, Path: path, Scope: "current", Body: json.RawMessage("{}")}); err != nil {
			t.Fatal(err)
		}
	}
	replies := make(chan ipc.Response, 16)
	go func() {
		defer close(replies)
		dec := json.NewDecoder(outR)
		for {
			var reply ipc.Response
			if dec.Decode(&reply) != nil {
				return
			}
			replies <- reply
		}
	}()
	waitFor := func(want ...int64) map[int64]ipc.Response {
		t.Helper()
		got := map[int64]ipc.Response{}
		deadline := time.After(15 * time.Second)
		for len(got) < len(want) {
			select {
			case r, ok := <-replies:
				if !ok {
					t.Fatalf("the pipe closed with %d of %d answers", len(got), len(want))
				}
				got[r.ID] = r
			case <-deadline:
				t.Fatalf("only %d of %d answers arrived: %+v", len(got), len(want), got)
			}
		}
		return got
	}

	// The first refresh holds the walk.
	send(1, http.MethodPost, "/api/sync")
	select {
	case <-walking:
	case <-time.After(5 * time.Second):
		t.Fatal("the first refresh never started its walk")
	}

	// Seven more refreshes arrive while it runs. They have to answer now: when
	// they waited for the walk, they sat on an IPC slot for as long as it ran,
	// and eight of those were the whole pool.
	for id := int64(2); id <= 8; id++ {
		send(id, http.MethodPost, "/api/sync")
	}
	got := waitFor(2, 3, 4, 5, 6, 7, 8)
	for id := int64(2); id <= 8; id++ {
		reply := got[id]
		if reply.Status != http.StatusOK {
			t.Fatalf("refresh %d answered %d: %s", id, reply.Status, reply.Error)
		}
		if !strings.Contains(string(reply.Body), `"refreshing":true`) {
			t.Fatalf("refresh %d did not say it was refreshing: %s", id, reply.Body)
		}
	}

	// With the burst answered, the pool is free again while the walk is still
	// running, so a cached read that asks Telegram for nothing is answered. The
	// pool is eight wide by design; what must not happen is a walk holding a
	// slot for its whole length.
	send(9, http.MethodGet, "/api/dialogs")
	if read := waitFor(9)[9]; read.Status != http.StatusOK || !strings.Contains(string(read.Body), `"dialogs"`) {
		t.Fatalf("the cached read was not answered while the walk ran: %d %s", read.Status, read.Body)
	}

	// The held refresh finishes only once the walk is released, and it is the
	// one that actually pulled the list.
	close(release)
	if held := waitFor(1)[1]; held.Status != http.StatusOK || strings.Contains(string(held.Body), `"refreshing":true`) {
		t.Fatalf("the walk's own refresh answered %d: %s", held.Status, held.Body)
	}
}

// With nothing cached there is no answer to give from it, so the caller is told
// the list is still coming rather than handed an empty list as the result.
func TestARefreshWithNothingCachedSaysTheListIsComing(t *testing.T) {
	s, walking, release, _ := syncServer(t, false)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/sync", s.handleSync)
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	defer inW.Close()
	defer outR.Close()
	go func() {
		_ = ipc.Serve(mux, s.hub, inR, outW)
		_ = outW.Close()
	}()
	enc := json.NewEncoder(inW)
	send := func(id int64) {
		t.Helper()
		if err := enc.Encode(ipc.Request{ID: id, Method: http.MethodPost, Path: "/api/sync", Scope: "current", Body: json.RawMessage("{}")}); err != nil {
			t.Fatal(err)
		}
	}
	replies := make(chan ipc.Response, 4)
	go func() {
		defer close(replies)
		dec := json.NewDecoder(outR)
		for {
			var reply ipc.Response
			if dec.Decode(&reply) != nil {
				return
			}
			replies <- reply
		}
	}()
	send(1)
	select {
	case <-walking:
	case <-time.After(5 * time.Second):
		t.Fatal("the first refresh never started its walk")
	}
	send(2)
	var second ipc.Response
	deadline := time.After(15 * time.Second)
	for second.ID != 2 {
		select {
		case r := <-replies:
			second = r
		case <-deadline:
			t.Fatal("the second refresh was never answered")
		}
	}
	if second.Status != http.StatusServiceUnavailable ||
		!strings.Contains(string(second.Body), `"dialogs_loading"`) ||
		!strings.Contains(string(second.Body), `"refreshing":true`) {
		t.Fatalf("a refresh with nothing cached answered %d: %s", second.Status, second.Body)
	}
	close(release)
}

// The handler is what decides this, so the same held walk through the handler
// directly is refused rather than waited on. This is the shape that used to
// spend the bound: eight of them held every IPC slot.
func TestTheSyncHandlerDoesNotWaitForTheWalk(t *testing.T) {
	s, walking, release, _ := syncServer(t, true)
	go func() {
		rec := httptest.NewRecorder()
		s.handleSync(rec, httptest.NewRequest(http.MethodPost, "/api/sync", strings.NewReader("{}")))
	}()
	select {
	case <-walking:
	case <-time.After(5 * time.Second):
		t.Fatal("the first refresh never started its walk")
	}
	started := time.Now()
	rec := httptest.NewRecorder()
	s.handleSync(rec, httptest.NewRequest(http.MethodPost, "/api/sync", strings.NewReader("{}")))
	if rec.Code != http.StatusOK {
		t.Fatalf("a refresh behind a held walk answered %d: %s", rec.Code, rec.Body)
	}
	if waited := time.Since(started); waited > time.Second {
		t.Fatalf("a refresh behind a held walk waited %s", waited)
	}
	if !strings.Contains(rec.Body.String(), `"refreshing":true`) {
		t.Fatalf("the answer did not say it was refreshing: %s", rec.Body)
	}
	close(release)
}
