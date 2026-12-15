// Package devguard protects the standalone HTTP server.
//
// The packaged app has no listening socket: the shell talks to the core over a
// pipe. The standalone server exists so a developer can open the interface in a
// browser, and it used to answer anyone on the machine, from any page, with no
// token at all. A cross-origin form post was enough to drive it, because the
// decoder ignores Content-Type.
//
// So: a token minted per run, required on every request; a Host check, so a
// name that resolves to loopback is not enough; and an Origin check, so a page
// on another site cannot post here even with a cookie.
package devguard

import (
	"crypto/rand"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
)

// CookieName carries the token after the first visit.
const CookieName = "uno_dev"

// Guard is the middleware.
type Guard struct {
	token   string
	hosts   map[string]bool
	origins map[string]bool
}

// New builds a guard for one run. addr is the address the server listens on,
// which is also the only host it will answer.
func New(token, addr string) *Guard {
	if token == "" {
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			// Without randomness there is no safe token, and a server without a
			// token must not run.
			panic("devguard: no random source")
		}
		token = hex.EncodeToString(buf)
	}
	g := &Guard{
		token:   token,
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

// Token is the value this run requires.
func (g *Guard) Token() string { return g.token }

// URL is the address to open, token included, so the first visit can set the
// cookie.
func (g *Guard) URL(base string) string {
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	return base + sep + "t=" + g.token
}

// Wrap enforces the three checks.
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
		token := r.URL.Query().Get("t")
		if token == "" {
			if c, err := r.Cookie(CookieName); err == nil {
				token = c.Value
			}
		}
		if token != g.token {
			http.Error(w, "this page needs the link the app printed", http.StatusForbidden)
			return
		}
		if r.URL.Query().Get("t") == g.token {
			http.SetCookie(w, &http.Cookie{
				Name:     CookieName,
				Value:    g.token,
				Path:     "/",
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
			})
		}
		next.ServeHTTP(w, r)
	})
}
