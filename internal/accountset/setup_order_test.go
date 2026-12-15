package accountset

import (
	"context"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestAddAccountWaitsForCurrentSetup(t *testing.T) {
	root := t.TempDir()
	settingUp := make(chan struct{})
	releaseSetup := make(chan struct{})
	preparedNext := make(chan bool, 1)
	var release sync.Once
	unblock := func() { release.Do(func() { close(releaseSetup) }) }
	r, err := New(root, func(paths Paths) (Instance, error) {
		if filepath.Base(paths.Session) != "session.bin" {
			_, _, ok, err := config.LoadShared(paths.Root)
			preparedNext <- ok && err == nil
		}
		return Instance{
			Hub:        tg.NewHub(),
			Start:      func(context.Context) {},
			Invalidate: func() {},
			Retire:     func() {},
			Close:      func() {},
			Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				close(settingUp)
				<-releaseSetup
				if err := config.SetShared(paths.Root, 1337, "fixture-app-hash"); err != nil {
					w.WriteHeader(http.StatusInternalServerError)
					return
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

	current := snapshot(t, r)
	setup, added := make(chan int, 1), make(chan int, 1)
	go func() { setup <- call(r, "POST", "/api/setup", current.Scope, "{}").Code }()
	select {
	case <-settingUp:
	case <-time.After(3 * time.Second):
		t.Fatal("setup never entered the active profile")
	}
	go func() { added <- call(r, "POST", "/api/accounts/select", current.Scope, `{"add":true}`).Code }()
	select {
	case <-preparedNext:
		t.Fatal("Add prepared a profile before setup had finished storing the app pair")
	case <-time.After(75 * time.Millisecond):
	}
	unblock()
	for _, done := range []<-chan int{setup, added} {
		select {
		case status := <-done:
			if status != http.StatusOK {
				t.Fatalf("setup/switch returned %d", status)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("setup and Add did not finish")
		}
	}
	select {
	case hasPair := <-preparedNext:
		if !hasPair {
			t.Fatal("Add prepared a profile without the saved pair")
		}
	default:
		t.Fatal("did not prepare a new profile")
	}

	if res := call(r, "POST", "/api/setup", current.Scope, "{}"); res.Code != http.StatusConflict {
		t.Fatalf("stale setup was accepted: %d", res.Code)
	}
}
