// Package devguard protects the standalone HTTP server.
//
// The packaged app has no listening socket: the shell talks to the core over a
// pipe. The standalone server exists so a developer can open the interface in a
// browser, and it used to answer anyone on the machine, from any page, with no
// token at all. A cross-origin form post was enough to drive it, because the
// decoder ignores Content-Type.
//
// So: a token required on every request; a Host check, so a name that resolves
// to loopback is not enough; and an Origin check, so a page on another site
// cannot post here even with a cookie.
//
// The token comes in two parts, because the address is printed. The address
// carries a handoff value that works exactly once: the first visit trades it
// for a session cookie and the handoff is spent, so a copy of the address that
// ends up in a terminal scrollback, a CI log or a screenshot is already dead by
// the time anyone reads it. The cookie holds the value the run actually keeps.
package devguard

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
	"sync"
)

// CookieName carries the session value after the first visit.
const CookieName = "uno_dev"

// Guard is the middleware.
type Guard struct {
	session string
	hosts   map[string]bool
	origins map[string]bool

	// handoff is the value in the printed address. It is read and spent under
	// the lock, because the browser's first requests arrive together.
	mu      sync.Mutex
	handoff string
}

// New builds a guard for one run. addr is the address the server listens on,
// which is also the only host it will answer.
func New(token, addr string) *Guard {
	if token == "" {
		token = randomHex()
	}
	g := &Guard{
		session: token,
		handoff: randomHex(),
		hosts:   map[string]bool{},
		origins: map[string]bool{},
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		host, port = addr, ""
	}
	for _, h := range []string{host, "127.0.0.1", "localhost"} {
		if h == "" {
			continue
		}
		if port != "" {
			g.hosts[net.JoinHostPort(h, port)] = true
			g.origins["http://"+net.JoinHostPort(h, port)] = true
		} else {
			g.hosts[h] = true
			g.origins["http://"+h] = true
		}
	}
	return g
}

func randomHex() string {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		// Without randomness there is no safe token, and a server without a
		// token must not run.
		panic("devguard: no random source")
	}
	return hex.EncodeToString(buf)
}

// URL is the address to open. Its token is good for one visit: the first
// request that carries it gets the session cookie instead.
func (g *Guard) URL(base string) string {
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	g.mu.Lock()
	handoff := g.handoff
	g.mu.Unlock()
	return base + sep + "t=" + handoff
}

// spendHandoff reports whether value is the printed token, and burns it.
func (g *Guard) spendHandoff(value string) bool {
	if value == "" {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.handoff == "" || subtle.ConstantTimeCompare([]byte(value), []byte(g.handoff)) != 1 {
		return false
	}
	g.handoff = ""
	return true
}

func (g *Guard) hasSession(value string) bool {
	return value != "" && subtle.ConstantTimeCompare([]byte(value), []byte(g.session)) == 1
}

// Wrap enforces the checks.
func (g *Guard) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A name that resolves to loopback is not the same as loopback: the Host
		// header has to be one we were given, or a page can point its own domain
		// at this port and talk to it.
		if !g.hosts[r.Host] {
			http.Error(w, "not here", http.StatusForbidden)
			return
		}
		// A browser sends Origin on a cross-site post. Ours is the only one we
		// accept, which is what stops a form on another site from driving this.
		if origin := r.Header.Get("Origin"); origin != "" && !g.origins[origin] {
			http.Error(w, "not here", http.StatusForbidden)
			return
		}
		// The session cookie is what a browser uses after the first visit. It is
		// checked first so a reload of the printed address still works after the
		// handoff has been spent.
		if c, err := r.Cookie(CookieName); err == nil && g.hasSession(c.Value) {
			next.ServeHTTP(w, r)
			return
		}
		if !g.spendHandoff(r.URL.Query().Get("t")) {
			http.Error(w, "this page needs the link the app printed", http.StatusForbidden)
			return
		}
		http.SetCookie(w, &http.Cookie{
			Name:     CookieName,
			Value:    g.session,
			Path:     "/",
			HttpOnly: true,
			Secure:   r.TLS != nil,
			SameSite: http.SameSiteStrictMode,
		})
		next.ServeHTTP(w, r)
	})
}
