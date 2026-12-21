package accountset

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"uno/internal/tg"
)

type harness struct {
	mu      sync.Mutex
	life    []string
	path    map[string]Paths
	hubs    map[string]*tg.Hub
	entered chan struct{}
	exited  chan struct{}
}

func (h *harness) prepare(p Paths) (Instance, error) {
	key := Primary
	if id := strings.TrimSuffix(filepath.Base(p.Session), ".bin"); id != "session" {
		key = id
	}
	hub := tg.NewHub()
	h.mu.Lock()
	h.hubs[key], h.path[key] = hub, p
	h.mu.Unlock()
	add := func(action string) {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.life = append(h.life, action+" "+key)
	}
	return Instance{
		Hub: hub,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if req.URL.Path == "/api/hold" {
				close(h.entered)
				<-req.Context().Done()
				close(h.exited)
			}
			_, _ = io.WriteString(w, key)
		}),
		Start:      func(context.Context) { add("start") },
		Invalidate: func() { add("invalidate") },
		Retire: func() {
			if key == Primary {
				select {
				case <-h.entered:
					select {
					case <-h.exited:
					default:
						add("retire before handler exited")
					}
				default:
				}
			}
			add("retire")
		},
		Close: func() { add("close") },
	}, nil
}

func call(r *Router, method, path, scope, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set(ScopeHeader, scope)
	out := httptest.NewRecorder()
	r.ServeHTTP(out, req)
	return out
}

func snapshot(t *testing.T, r *Router) Snapshot {
	t.Helper()
	response := call(r, "GET", "/api/accounts/bootstrap", "", "")
	var out Snapshot
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &out) != nil {
		t.Fatalf("bootstrap response: %d %s", response.Code, response.Body.String())
	}
	return out
}

func TestSwitchCancelsOldRequestsAndNeverReusesScope(t *testing.T) {
	root := t.TempDir()
	legacy := filepath.Join(root, "session.bin")
	if err := os.WriteFile(legacy, []byte("original protected data"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := &harness{path: map[string]Paths{}, hubs: map[string]*tg.Hub{}, entered: make(chan struct{}), exited: make(chan struct{})}
	events := tg.NewHub()
	ch, unsubscribe := events.Subscribe()
	defer unsubscribe()
	r, err := New(root, h.prepare, events)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	old := snapshot(t, r)
	if old.Active != Primary || h.path[Primary].Dir != root || h.path[Primary].Session != legacy {
		t.Fatalf("existing profile moved: %+v %+v", old, h.path[Primary])
	}
	h.hubs[Primary].Publish(tg.Event{Type: "message", Data: "old visible"})
	select {
	case msg := <-ch:
		if msg.Scope != old.Scope || msg.Data != "old visible" {
			t.Fatalf("event scope = %+v", msg)
		}
	case <-time.After(time.Second):
		t.Fatal("did not forward current account event")
	}

	if got := call(r, "GET", "/api/messages", "", ""); got.Code != http.StatusConflict {
		t.Fatalf("unscoped request accepted: %d", got.Code)
	}
	go call(r, "GET", "/api/hold", old.Scope, "")
	select {
	case <-h.entered:
	case <-time.After(time.Second):
		t.Fatal("old account request did not start")
	}
	if got := call(r, "POST", "/api/accounts/select", old.Scope, `{"add":true}`); got.Code != http.StatusOK {
		t.Fatalf("could not add: %d %s", got.Code, got.Body)
	}
	select {
	case <-h.exited:
	default:
		t.Fatal("the old request ran past account switch")
	}
	new := snapshot(t, r)
	p := h.path[new.Active]
	if new.Active == Primary || p.Dir != filepath.Join(root, "accounts", new.Active) ||
		p.LegacySession != "" || p.Session != filepath.Join(root, "account-sessions", new.Active+".bin") {
		t.Fatalf("new profile not isolated: %+v %+v", new, p)
	}
	if !reflect.DeepEqual(h.life, []string{"start primary", "invalidate primary", "retire primary", "close primary", "start " + new.Active}) {
		t.Fatalf("old client did not fully stop first: %v", h.life)
	}
	if got := call(r, "POST", "/api/send", old.Scope, "{}"); got.Code != http.StatusConflict {
		t.Fatalf("old send was routed to new account: %d", got.Code)
	}
	if got := call(r, "GET", "/api/messages", new.Scope, ""); got.Body.String() != new.Active {
		t.Fatalf("new app was not routed to new account: %d %s", got.Code, got.Body)
	}
	h.hubs[Primary].Publish(tg.Event{Type: "message", Data: "old late"})
	h.hubs[new.Active].Publish(tg.Event{Type: "message", Data: "new"})
	select {
	case msg := <-ch:
		if msg.Scope != new.Scope || msg.Data != "new" {
			t.Fatalf("old event crossed accounts: %+v", msg)
		}
	case <-time.After(time.Second):
		t.Fatal("did not forward new account event")
	}
	if got := call(r, "POST", "/api/accounts/select", new.Scope, `{"id":"primary"}`); got.Code != http.StatusOK {
		t.Fatalf("could not return to original: %d %s", got.Code, got.Body)
	}
	again := snapshot(t, r)
	if again.Active != Primary || again.Scope == old.Scope || again.Scope == new.Scope {
		t.Fatalf("switch reused an old scope: %+v", again)
	}
	original, err := os.ReadFile(legacy)
	if err != nil || string(original) != "original protected data" {
		t.Fatalf("legacy session changed: %q %v", original, err)
	}
	saved, err := Load(root)
	if err != nil || saved.Active != Primary || len(saved.Profiles) != 2 {
		t.Fatalf("profile selection not persisted: %+v %v", saved, err)
	}
}

func TestProfileIDsAreOnlyPrimaryOrGeneratedHex(t *testing.T) {
	root := t.TempDir()
	invalid := []string{
		"", ".", "..", "../primary", "primary/../x", "Primary",
		strings.Repeat("a", 31), strings.Repeat("a", 33),
		strings.Repeat("A", 32), strings.Repeat("g", 32),
		strings.Repeat("a", 32) + "\n",
	}
	for _, id := range invalid {
		if _, err := ProfilePaths(root, id); err == nil {
			t.Fatalf("ProfilePaths accepted %q", id)
		}
	}
	if err := (Registry{Active: Primary, Profiles: []Profile{{ID: Primary}, {ID: strings.Repeat("A", 32)}}}).validate(); err == nil {
		t.Fatal("registry accepted an uppercase profile ID")
	}
	generated := strings.Repeat("a", 32)
	for _, id := range []string{Primary, generated} {
		if _, err := ProfilePaths(root, id); err != nil {
			t.Fatalf("ProfilePaths refused %q: %v", id, err)
		}
	}
}

func TestRegistryRejectsBrokenIndexAndRedirectedProfile(t *testing.T) {
	root := t.TempDir()
	if _, err := ProfilePaths(root, "../primary"); err == nil {
		t.Fatal("accepted an invalid local path")
	}
	if err := os.WriteFile(filepath.Join(root, indexFile), []byte(`{"active":"missing","profiles":[{"id":"primary"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(root); err == nil {
		t.Fatal("invalid saved account silently fell back to the first profile")
	}
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation can require a Windows developer privilege")
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "accounts")); err != nil {
		t.Fatal(err)
	}
	if _, err := ProfilePaths(root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"); err == nil {
		t.Fatal("accepted a redirected account store")
	}
}
