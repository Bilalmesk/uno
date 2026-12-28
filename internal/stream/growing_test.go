package stream

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// growingFixture is a media item that arrives in pieces: everything before
// `ready` is here, the rest lands when the test lets it.
type growingFixture struct {
	mu    sync.Mutex
	body  []byte
	ready int
	gate  chan struct{}
}

func (g *growingFixture) readAt(ctx context.Context, p []byte, off int64) (int, error) {
	for {
		g.mu.Lock()
		ready := g.ready
		g.mu.Unlock()
		if int(off) < ready {
			n := len(p)
			if int(off)+n > ready {
				n = ready - int(off)
			}
			g.mu.Lock()
			copy(p[:n], g.body[off:off+int64(n)])
			g.mu.Unlock()
			return n, nil
		}
		select {
		case <-g.gate:
			continue
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
}

func (g *growingFixture) unlock() {
	g.mu.Lock()
	g.ready = len(g.body)
	g.mu.Unlock()
	close(g.gate)
}

// A range is answered from a file that is not all here, and the length in the
// header is the whole file rather than what has landed.
func TestAGrowingItemAnswersARangeItHas(t *testing.T) {
	body := []byte(strings.Repeat("0123456789", 100))
	g := &growingFixture{body: body, ready: 400, gate: make(chan struct{})}
	srv, err := New(nil)
	if err != nil {
		t.Fatalf("starting the media server: %v", err)
	}
	defer srv.Close()
	srv.RegisterGrowing("grow", Growing{Size: int64(len(body)), Mime: "video/mp4", ReadAt: g.readAt})
	url := srv.Mint("grow")
	if url == "" {
		t.Fatal("no URL for the growing item")
	}
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatalf("building the request: %v", err)
	}
	// The first four hundred bytes are here and the rest is not: the range is
	// answered from what has landed, and the header still says the whole file.
	req.Header.Set("Range", "bytes=0-399")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("status is %d, want 206", resp.StatusCode)
	}
	if got := resp.Header.Get("Content-Range"); got != "bytes 0-399/1000" {
		t.Fatalf("Content-Range is %q, want the whole file as the total", got)
	}
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("reading the range: %v", err)
	}
	if string(got) != string(body[:400]) {
		t.Fatalf("range is %q, want the first four hundred bytes", got)
	}
}

// A range the file already holds is answered exactly, without waiting for the
// rest: this is what lets a player read an index at the end of an mp4.
func TestAGrowingItemAnswersARangeFromTheEnd(t *testing.T) {
	body := []byte(strings.Repeat("abcdefghij", 100))
	g := &growingFixture{body: body, gate: make(chan struct{})}
	// Only the last 100 bytes are here, the way a tail fetch leaves a file.
	g.ready = 0
	srv, err := New(nil)
	if err != nil {
		t.Fatalf("starting the media server: %v", err)
	}
	defer srv.Close()
	// A reader that answers the tail and waits for everything else.
	tail := Growing{Size: int64(len(body)), Mime: "video/mp4", ReadAt: func(ctx context.Context, p []byte, off int64) (int, error) {
		if off >= 900 {
			n := copy(p, body[off:])
			return n, nil
		}
		return g.readAt(ctx, p, off)
	}}
	srv.RegisterGrowing("tail", tail)
	url := srv.Mint("tail")
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatalf("building the request: %v", err)
	}
	req.Header.Set("Range", "bytes=900-999")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("status is %d, want 206", resp.StatusCode)
	}
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("reading the range: %v", err)
	}
	if string(got) != string(body[900:]) {
		t.Fatalf("range is %q, want the last hundred bytes", got)
	}
}

// A read that is still waiting stops when the request does, rather than holding
// the connection open for a file that may never arrive.
func TestAReadStopsWhenTheRequestDoes(t *testing.T) {
	g := &growingFixture{body: []byte(strings.Repeat("x", 1000)), gate: make(chan struct{})}
	srv, err := New(nil)
	if err != nil {
		t.Fatalf("starting the media server: %v", err)
	}
	defer srv.Close()
	srv.RegisterGrowing("wait", Growing{Size: 1000, Mime: "video/mp4", ReadAt: g.readAt})
	url := srv.Mint("wait")
	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		t.Fatalf("building the request: %v", err)
	}
	errc := make(chan error, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			errc <- err
			return
		}
		_, err = io.ReadAll(resp.Body)
		resp.Body.Close()
		errc <- err
	}()
	time.Sleep(100 * time.Millisecond)
	cancel()
	select {
	case <-errc:
	case <-time.After(5 * time.Second):
		t.Fatal("the read outlived the request that asked for it")
	}
}
