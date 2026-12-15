package accountset

import (
	"context"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"uno/internal/tg"
)

func TestLogoutCleanupCannotFollowAnAccountSwitch(t *testing.T) {
	preparing, resume := make(chan struct{}), make(chan struct{})
	handled := make(chan string, 1)
	var once sync.Once
	unblock := func() { once.Do(func() { close(resume) }) }
	r, err := New(t.TempDir(), func(p Paths) (Instance, error) {
		if filepath.Base(p.Session) != "session.bin" {
			close(preparing)
			<-resume
		}
		return Instance{
			Hub: tg.NewHub(), Start: func(context.Context) {}, Invalidate: func() {}, Retire: func() {}, Close: func() {},
			Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if req.URL.Path == "/api/auth/logout-cleanup" {
					handled <- p.Session
				}
				w.WriteHeader(http.StatusOK)
			}),
		}, nil
	}, tg.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer unblock()

	old := snapshot(t, r)
	switched, retried := make(chan int, 1), make(chan int, 1)
	go func() { switched <- call(r, "POST", "/api/accounts/select", old.Scope, `{"add":true}`).Code }()
	select {
	case <-preparing:
	case <-time.After(3 * time.Second):
		t.Fatal("switch did not begin")
	}
	go func() { retried <- call(r, "POST", "/api/auth/logout-cleanup", old.Scope, "").Code }()
	select {
	case <-handled:
		t.Fatal("cleanup ran while its profile was being replaced")
	case <-time.After(75 * time.Millisecond):
	}
	unblock()
	select {
	case code := <-switched:
		if code != http.StatusOK {
			t.Fatalf("switch failed: %d", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("switch did not complete")
	}
	select {
	case code := <-retried:
		if code != http.StatusConflict {
			t.Fatalf("stale cleanup was not rejected: %d", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("stale cleanup held the old account open")
	}
	select {
	case path := <-handled:
		t.Fatalf("stale cleanup touched a stored profile: %s", path)
	default:
	}
}
