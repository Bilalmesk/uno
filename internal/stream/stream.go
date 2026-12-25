// Package stream serves one media file at a time to the window over a loopback
// HTTP server.
//
// The window cannot play media over Uno's own uno:// scheme: the web view
// refuses to load media from it at all ("Media load rejected by URL safety
// check"), whatever headers the handler sets. A local HTTP server is the only
// way to give a video element something it will play, and HTTP is also what
// makes seeking work: the player asks for a byte range and http.ServeContent
// answers it.
//
// A listener on a loopback port is a small door, so it is built to be a boring
// one. It binds 127.0.0.1 on a port the system picks, it only answers to the
// host name it was given (a page cannot point a DNS name at it), and every
// request must carry a random token minted for exactly one media item in this
// session. There is no path that names a file: the token is the whole address,
// so a URL cannot be edited into another file. Signing out bumps the session
// and drops every token, so a URL handed out before a sign-out is dead
// afterwards, which is the same rule the cache wipe follows.
package stream

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
)

// Fetcher makes one media item available on disk and says what it is. It is
// called with the id that was minted, never with anything the page supplied.
type Fetcher func(ctx context.Context, id string) (path string, mime string, err error)

type token struct {
	epoch uint64
	id    string
}

// Server is the loopback media server.
type Server struct {
	ln      net.Listener
	host    string
	fetch   Fetcher
	acquire func() func()

	mu       sync.Mutex
	epoch    uint64
	tokens   map[string]token
	byID     map[string]string
	fixtures map[string]fixture

	srv *http.Server
}

type fixture struct {
	path string
	mime string
}

// New starts the server on a loopback port chosen by the system.
func New(fetch Fetcher) (*Server, error) {
	return NewWithLease(fetch, nil)
}

// NewWithLease holds the cache across a fetch, opening the returned file,
// and serving its last byte. The callback releases it on every exit path.
func NewWithLease(fetch Fetcher, acquire func() func()) (*Server, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	s := &Server{
		ln:       ln,
		host:     ln.Addr().String(),
		fetch:    fetch,
		acquire:  acquire,
		tokens:   map[string]token{},
		byID:     map[string]string{},
		fixtures: map[string]fixture{},
	}
	s.srv = &http.Server{
		Handler:           s,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if err := s.srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Printf("stream: the media server stopped: %v", err) // logscan:allow the playback listener's own failure, and net/http returns a fixed sentence rather than a value from a request
		}
	}()
	return s, nil
}

// Addr is the loopback address the server listens on.
func (s *Server) Addr() string { return s.host }

// Close stops the listener.
func (s *Server) Close() error { return s.srv.Close() }

// Mint returns a URL for one media item. Asking twice for the same item in the
// same session returns the same URL, so opening a video repeatedly does not
// pile up tokens.
func (s *Server) Mint(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if tok, ok := s.byID[id]; ok {
		if t, live := s.tokens[tok]; live && t.epoch == s.epoch {
			return "http://" + s.host + "/m/" + tok
		}
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		// Without randomness there is no safe token, so there is no URL. The
		// caller shows a plain failure rather than handing out a guessable one.
		return ""
	}
	tok := hex.EncodeToString(buf)
	s.tokens[tok] = token{epoch: s.epoch, id: id}
	s.byID[id] = tok
	return "http://" + s.host + "/m/" + tok
}

// Invalidate ends the current session: every URL minted so far stops working.
// Signing out calls it before anything of the next account can be served.
func (s *Server) Invalidate() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.epoch++
	s.tokens = map[string]token{}
	s.byID = map[string]string{}
}

// RegisterFixture makes a file on disk servable under an id. Only the build's
// own probe uses it: it needs one clip to play that is not a Telegram message.
func (s *Server) RegisterFixture(id, path, mime string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fixtures[id] = fixture{path: path, mime: mime}
}

// ServeHTTP answers one media request.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// A page must not be able to reach this server through a name that resolves
	// to loopback: the Host header has to be the address the server was given.
	if r.Host != s.host {
		deny(w)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	const prefix = "/m/"
	if len(r.URL.Path) <= len(prefix) || r.URL.Path[:len(prefix)] != prefix {
		deny(w)
		return
	}
	tok := r.URL.Path[len(prefix):]

	s.mu.Lock()
	t, ok := s.tokens[tok]
	epoch := s.epoch
	fix, isFixture := s.fixtures[t.id]
	s.mu.Unlock()
	if !ok || t.epoch != epoch {
		deny(w)
		return
	}

	path, mime := fix.path, fix.mime
	if !isFixture {
		if s.fetch == nil {
			deny(w)
			return
		}
		var err error
		if s.acquire != nil {
			defer s.acquire()()
		}
		path, mime, err = s.fetch(r.Context(), t.id)
		if err != nil {
			// The reason names a chat or a file, so it stays in the core's log
			// and not in the answer.
			log.Printf("stream: could not prepare a media item")
			http.Error(w, "that media is not available", http.StatusNotFound)
			return
		}
	}

	f, err := os.Open(path)
	if err != nil {
		log.Printf("stream: could not open a media item")
		http.Error(w, "that media is not available", http.StatusNotFound)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "that media is not available", http.StatusNotFound)
		return
	}

	if mime != "" {
		w.Header().Set("Content-Type", mime)
	}
	w.Header().Set("Accept-Ranges", "bytes")
	// A capability URL is not something to keep in a cache on disk.
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", st.ModTime(), f)
}

// deny answers without saying whether the token ever existed.
func deny(w http.ResponseWriter) {
	http.Error(w, "not found", http.StatusForbidden)
}
