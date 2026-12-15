package accountset

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"

	"uno/internal/tg"
)

// ScopeHeader never travels over the Windows network. IPC attaches it after
// the shell has verified that a request came from Uno's own page.
const ScopeHeader = "X-Uno-Account-Scope"

// An Instance owns the resources for exactly one profile. Prepare must not
// start Telegram work before Start. Invalidate revokes old media immediately;
// Retire stops Telegram after existing requests have drained. Close then
// closes the profile store.
type Instance struct {
	Handler    http.Handler
	Hub        *tg.Hub
	Start      func(context.Context)
	Invalidate func()
	Retire     func()
	Close      func()
}

type Factory func(Paths) (Instance, error)

type slot struct {
	Instance
	profile string
	scope   string
	ctx     context.Context
	cancel  context.CancelFunc
	users   sync.WaitGroup
}

type Snapshot struct {
	Active   string    `json:"active"`
	Scope    string    `json:"scope"`
	Profiles []Profile `json:"profiles"`
}

type Router struct {
	root    string
	factory Factory
	events  *tg.Hub

	change sync.Mutex // transitions/shutdown
	mu     sync.Mutex // profile list + active reference + lease registration
	index  Registry
	active *slot
}

func New(root string, factory Factory, events *tg.Hub) (*Router, error) {
	index, err := Load(root)
	if err != nil {
		return nil, err
	}
	r := &Router{root: root, factory: factory, events: events, index: index}
	first, err := r.prepare(index.Active)
	if err != nil {
		return nil, err
	}
	r.active = first
	r.start(first)
	return r, nil
}

func (r *Router) prepare(profile string) (*slot, error) {
	paths, err := ProfilePaths(r.root, profile)
	if err != nil {
		return nil, err
	}
	scope, err := RandomID()
	if err != nil {
		return nil, err
	}
	instance, err := r.factory(paths)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &slot{Instance: instance, profile: profile, scope: scope, ctx: ctx, cancel: cancel}, nil
}

func (r *Router) start(s *slot) {
	ch, unsub := s.Hub.Subscribe()
	go func() {
		defer unsub()
		for {
			select {
			case <-s.ctx.Done():
				return
			case event, ok := <-ch:
				if !ok {
					return
				}
				r.mu.Lock()
				if r.active == s {
					if status, ok := event.Data.(tg.Status); event.Type == "state" && ok && status.State == tg.StateReady && status.Self != nil {
						r.rememberName(s.profile, strings.TrimSpace(status.Self.FirstName+" "+status.Self.LastName))
					}
					event.Scope = s.scope
					r.events.Publish(event)
				}
				r.mu.Unlock()
			}
		}
	}()
	s.Start(s.ctx)
}

func (r *Router) rememberName(id, label string) {
	if label == "" {
		return
	}
	profiles := append([]Profile(nil), r.index.Profiles...)
	for i := range profiles {
		if profiles[i].ID == id && profiles[i].Label != label {
			profiles[i].Label = label
			next := Registry{Active: r.index.Active, Profiles: profiles}
			if next.Save(r.root) == nil {
				r.index = next
			}
			return
		}
	}
}

func (s *slot) retire() {
	s.cancel()     // cancels every leased route and the profile download queue
	s.Invalidate() // revoke old playback before another window can render
	s.users.Wait() // don't clear a client an in-flight handler is still using
	s.Retire()
	s.Close() // a request already in flight could only have touched its own DB
}

func (r *Router) Close() {
	r.change.Lock()
	defer r.change.Unlock()
	r.mu.Lock()
	prev := r.active
	r.active = nil
	r.mu.Unlock()
	if prev != nil {
		prev.retire()
	}
}

func (r *Router) snapshot() (Snapshot, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.active == nil {
		return Snapshot{}, false
	}
	return Snapshot{
		Active: r.active.profile, Scope: r.active.scope,
		Profiles: append([]Profile(nil), r.index.Profiles...),
	}, true
}

func jsonResponse(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func reject(w http.ResponseWriter, code int, msg string) {
	jsonResponse(w, code, map[string]string{"error": msg})
}

func (r *Router) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	scope := req.Header.Get(ScopeHeader)
	switch req.URL.Path {
	case "/api/accounts/bootstrap":
		if req.Method != http.MethodGet {
			reject(w, http.StatusMethodNotAllowed, "Use GET to read saved accounts.")
			return
		}
		snap, ok := r.snapshot()
		if !ok {
			reject(w, http.StatusServiceUnavailable, "Uno is switching accounts. Try again in a moment.")
			return
		}
		jsonResponse(w, http.StatusOK, snap)
		return
	case "/api/accounts/select":
		r.selectAccount(w, req, scope)
		return
	case "/api/setup", "/api/auth/logout", "/api/auth/logout-cleanup":
		if req.Method == http.MethodPost {
			// Serialize profile transitions with setup and explicit local
			// cache cleanup. Take this lock before registering the lease,
			// so a cleanup waiting on a switch can't hold the old slot open.
			r.change.Lock()
			defer r.change.Unlock()
		}
	}

	r.mu.Lock()
	s := r.active
	if s == nil || scope == "" || s.scope != scope {
		r.mu.Unlock()
		reject(w, http.StatusConflict, "This view no longer belongs to the active account. Reopen Uno.")
		return
	}
	s.users.Add(1)
	r.mu.Unlock()
	defer s.users.Done()

	ctx, cancel := context.WithCancel(req.Context())
	stop := context.AfterFunc(s.ctx, cancel)
	defer cancel()
	defer stop()
	if s.ctx.Err() != nil {
		reject(w, http.StatusConflict, "Uno is switching accounts.")
		return
	}
	s.Handler.ServeHTTP(w, req.WithContext(ctx))
}

func (r *Router) selectAccount(w http.ResponseWriter, req *http.Request, scope string) {
	if req.Method != http.MethodPost {
		reject(w, http.StatusMethodNotAllowed, "Use POST to change accounts.")
		return
	}
	var input struct {
		ID  string `json:"id"`
		Add bool   `json:"add"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 256)).Decode(&input); err != nil || input.Add == (input.ID != "") {
		reject(w, http.StatusBadRequest, "Choose a saved account or add another one.")
		return
	}
	r.change.Lock()
	defer r.change.Unlock()
	r.mu.Lock()
	prev := r.active
	if prev == nil || scope == "" || prev.scope != scope {
		r.mu.Unlock()
		reject(w, http.StatusConflict, "This view no longer belongs to the active account. Reopen Uno.")
		return
	}
	if input.ID == prev.profile {
		r.mu.Unlock()
		jsonResponse(w, http.StatusOK, map[string]bool{"reload": false})
		return
	}
	r.mu.Unlock()

	id := input.ID
	if input.Add {
		var err error
		id, err = RandomID()
		if err != nil {
			reject(w, http.StatusInternalServerError, "Could not create a local account ID.")
			return
		}
	}
	r.mu.Lock()
	existing := r.index.Has(id)
	r.mu.Unlock()
	if input.Add && existing || !input.Add && !existing {
		reject(w, http.StatusBadRequest, "That local account is not available.")
		return
	}
	next, err := r.prepare(id)
	if err != nil {
		reject(w, http.StatusInternalServerError, "Could not open that local account. Your current account has not changed.")
		return
	}

	r.mu.Lock()
	index := Registry{Active: id, Profiles: append([]Profile(nil), r.index.Profiles...)}
	if input.Add {
		index.Profiles = append(index.Profiles, Profile{ID: id})
	}
	err = index.Save(r.root)
	if err == nil {
		r.index = index
		r.active = nil
	}
	r.mu.Unlock()
	if err != nil {
		next.retire()
		reject(w, http.StatusInternalServerError, "Could not save the selected account. Your current account has not changed.")
		return
	}
	prev.retire()
	r.mu.Lock()
	r.active = next
	r.mu.Unlock()
	r.start(next)
	jsonResponse(w, http.StatusOK, map[string]bool{"reload": true})
}

// ErrDifferentAccount keeps a profile from opening one Telegram account over
// another's stored cache (for example after signing out and entering a different
// phone). Choose Add account instead; signing out never migrates the cache.
var ErrDifferentAccount = errors.New("This profile belongs to a different Telegram account. Choose Add account to sign in separately.")
