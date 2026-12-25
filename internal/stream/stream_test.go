package stream

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// newTestServer writes a file of recognisable bytes and returns a server whose
// fetcher serves it for any id.
func newTestServer(t *testing.T, body string) (*Server, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write test clip: %v", err)
	}
	s, err := New(func(ctx context.Context, id string) (string, string, error) {
		return path, "video/mp4", nil
	})
	if err != nil {
		t.Fatalf("start stream server: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, path
}

func get(t *testing.T, url string, header map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	for k, v := range header {
		if k == "Host" {
			req.Host = v
			continue
		}
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request %s: %v", url, err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

// A player asks for a byte range and must get exactly that range back, which
// is what makes seeking work at all.
func TestRangeRequestGetsExactlyThatRange(t *testing.T) {
	body := strings.Repeat("0123456789", 100) // 1000 bytes
	s, _ := newTestServer(t, body)
	url := s.Mint("peer:1:7")

	resp := get(t, url, map[string]string{"Range": "bytes=100-199"})
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("range request answered %d, want 206", resp.StatusCode)
	}
	if got, want := resp.Header.Get("Content-Range"), fmt.Sprintf("bytes 100-199/%d", len(body)); got != want {
		t.Fatalf("Content-Range is %q, want %q", got, want)
	}
	if got, want := resp.Header.Get("Accept-Ranges"), "bytes"; got != want {
		t.Fatalf("Accept-Ranges is %q, want %q", got, want)
	}
	raw, _ := io.ReadAll(resp.Body)
	if string(raw) != body[100:200] {
		t.Fatalf("range body is %q, want %q", string(raw), body[100:200])
	}
}

// A whole-file request still works, and says it takes ranges.
func TestWholeFileIsServedWithRangeSupport(t *testing.T) {
	body := "not really an mp4, but it is bytes"
	s, _ := newTestServer(t, body)
	resp := get(t, s.Mint("a"), nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("answered %d, want 200", resp.StatusCode)
	}
	if got := resp.Header.Get("Accept-Ranges"); got != "bytes" {
		t.Fatalf("Accept-Ranges is %q, want bytes", got)
	}
	if got := resp.Header.Get("Content-Type"); got != "video/mp4" {
		t.Fatalf("Content-Type is %q, want video/mp4", got)
	}
	raw, _ := io.ReadAll(resp.Body)
	if string(raw) != body {
		t.Fatalf("body is %q, want %q", string(raw), body)
	}
}

// The token is the whole address, so a wrong or missing one gets nothing.
func TestWrongOrMissingTokenIsRefused(t *testing.T) {
	s, _ := newTestServer(t, "secret bytes")
	base := "http://" + s.Addr()

	cases := map[string]string{
		"no token":      base + "/m/",
		"wrong token":   base + "/m/0000000000000000000000000000000000000000000000000000000000000000",
		"another path":  base + "/media/clip.mp4",
		"root":          base + "/",
		"token in path": base + "/m/x/y",
	}
	for name, url := range cases {
		if resp := get(t, url, nil); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: answered %d, want 403", name, resp.StatusCode)
		}
	}
}

// Signing out kills every URL handed out before it. A URL minted for the first
// account must not serve anything to the second.
func TestSignOutInvalidatesEveryOutstandingURL(t *testing.T) {
	s, _ := newTestServer(t, "first account's private video")
	url := s.Mint("peer:1:7")
	if resp := get(t, url, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("before sign-out answered %d, want 200", resp.StatusCode)
	}

	s.Invalidate()

	if resp := get(t, url, nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("after sign-out the old URL answered %d, want 403", resp.StatusCode)
	}
	// A new session mints a working URL again, and it is not the old one.
	fresh := s.Mint("peer:1:7")
	if fresh == url {
		t.Fatal("the URL after sign-out is the same as before it")
	}
	if resp := get(t, fresh, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("after sign-out a fresh URL answered %d, want 200", resp.StatusCode)
	}
}

// One token reaches one item and cannot be edited into another.
func TestOneTokenServesOnlyItsOwnItem(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.mp4")
	b := filepath.Join(dir, "b.mp4")
	_ = os.WriteFile(a, []byte("AAAA"), 0o600)
	_ = os.WriteFile(b, []byte("BBBB"), 0o600)
	s, err := New(func(ctx context.Context, id string) (string, string, error) {
		if id == "a" {
			return a, "video/mp4", nil
		}
		return b, "video/mp4", nil
	})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })

	ua, ub := s.Mint("a"), s.Mint("b")
	if ua == ub {
		t.Fatal("two items were given the same token")
	}
	for url, want := range map[string]string{ua: "AAAA", ub: "BBBB"} {
		resp := get(t, url, nil)
		raw, _ := io.ReadAll(resp.Body)
		if string(raw) != want {
			t.Fatalf("token served %q, want %q", string(raw), want)
		}
	}
}

// A page must not reach the server through another host name that resolves to
// loopback, so the Host header has to match the address the server was given.
func TestForeignHostHeaderIsRefused(t *testing.T) {
	s, _ := newTestServer(t, "bytes")
	url := s.Mint("x")
	resp := get(t, url, map[string]string{"Host": "attacker.example"})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("answered %d for a foreign Host, want 403", resp.StatusCode)
	}
}

// Opening the same item twice reuses its token instead of minting another.
func TestMintingTheSameItemTwiceReusesTheToken(t *testing.T) {
	s, _ := newTestServer(t, "bytes")
	if first, second := s.Mint("peer:1:7"), s.Mint("peer:1:7"); first != second {
		t.Fatalf("two URLs for one item: %q and %q", first, second)
	}
}

// The listener is loopback only, on a port the system picks. A fixed port or a
// wildcard address would let anything on the network knock on it.
func TestBindsLoopbackOnAPickedPort(t *testing.T) {
	s, _ := newTestServer(t, "bytes")
	addr := s.Addr()
	if !strings.HasPrefix(addr, "127.0.0.1:") {
		t.Fatalf("listening on %q, want 127.0.0.1 only", addr)
	}
	if strings.HasSuffix(addr, ":0") {
		t.Fatalf("listening on %q, want a port the system picked", addr)
	}
	if url := s.Mint("x"); !strings.HasPrefix(url, "http://127.0.0.1:") {
		t.Fatalf("minted %q, want a loopback URL", url)
	}
}

// Serving a file must not write a path, a URL or a media id into the log: the
// log is a file a person can share when something goes wrong.
func TestServingWritesNothingSensitiveToTheLog(t *testing.T) {
	var buf strings.Builder
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	s, _ := newTestServer(t, "bytes")
	url := s.Mint("peer:42:7")
	if resp := get(t, url, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("answered %d, want 200", resp.StatusCode)
	}
	out := buf.String()
	for _, secret := range []string{"peer:42", "127.0.0.1", "/m/", "clip.mp4"} {
		if strings.Contains(out, secret) {
			t.Fatalf("the log carries %q: %s", secret, out)
		}
	}
}

// A fetch returns a path. Releasing it before ServeHTTP opens the file
// would allow cache cleanup to remove it in between.
func TestLeaseSpansFetchAndServe(t *testing.T) {
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(path, []byte("clip"), 0600); err != nil {
		t.Fatal(err)
	}
	var active atomic.Bool
	released := make(chan struct{})
	s, err := NewWithLease(func(context.Context, string) (string, string, error) {
		if !active.Load() {
			return "", "", fmt.Errorf("missing media lease")
		}
		return path, "video/mp4", nil
	}, func() func() {
		active.Store(true)
		return func() { active.Store(false); _ = os.Remove(path); close(released) }
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	resp := get(t, s.Mint("clip"), nil)
	body, err := io.ReadAll(resp.Body)
	if err != nil || string(body) != "clip" {
		t.Fatalf("read %q: %v", body, err)
	}
	select {
	case <-released:
	case <-time.After(3 * time.Second):
		t.Fatal("lease not released")
	}
}
