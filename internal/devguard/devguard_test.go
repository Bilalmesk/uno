package devguard

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func okHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
}

func request(t *testing.T, g *Guard, method, target, host string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	if host != "" {
		req.Host = host
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	g.Wrap(okHandler()).ServeHTTP(rec, req)
	return rec
}

// handoff is the token in the address the app prints.
func handoff(t *testing.T, g *Guard, base string) string {
	t.Helper()
	u, err := url.Parse(g.URL(base))
	if err != nil {
		t.Fatalf("the printed address does not parse: %v", err)
	}
	return u.Query().Get("t")
}

// The session cookie is Secure only when the request itself arrived over TLS.
func TestSessionCookieIsSecureOnlyOverTLS(t *testing.T) {
	for _, secure := range []bool{false, true} {
		g := New("tok", "127.0.0.1:8787")
		req := httptest.NewRequest("GET", "/?t="+handoff(t, g, "http://127.0.0.1:8787"), nil)
		req.Host = "127.0.0.1:8787"
		if secure {
			req.TLS = &tls.ConnectionState{}
		}
		rec := httptest.NewRecorder()
		g.Wrap(okHandler()).ServeHTTP(rec, req)
		cookies := rec.Result().Cookies()
		if rec.Code != http.StatusOK || len(cookies) != 1 {
			t.Fatalf("tls=%v: answered %d with cookies %v", secure, rec.Code, cookies)
		}
		if cookies[0].Secure != secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
			t.Fatalf("tls=%v: cookie %+v", secure, cookies[0])
		}
	}
}

// The printed address is served, and it leaves a cookie so the page's own
// requests do not need it.
func TestTheRealThingIsServed(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	rec := request(t, g, "GET", "/api/state?t="+handoff(t, g, "http://127.0.0.1:8787"), "127.0.0.1:8787", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("answered %d, want 200", rec.Code)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 || cookies[0].Name != CookieName {
		t.Fatalf("no session cookie was set: %v", cookies)
	}
	// The page's next request carries the cookie and nothing else.
	req := httptest.NewRequest("GET", "/api/state", nil)
	req.Host = "127.0.0.1:8787"
	req.AddCookie(cookies[0])
	rec = httptest.NewRecorder()
	g.Wrap(okHandler()).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("with the cookie answered %d, want 200", rec.Code)
	}
}

// The address is printed, so it is treated as a thing that can leak: it works
// once, and the session it hands out keeps working after it is spent.
func TestThePrintedLinkWorksOnce(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	link := handoff(t, g, "http://127.0.0.1:8787")
	first := request(t, g, "GET", "/index.html?t="+link, "127.0.0.1:8787", nil)
	if first.Code != http.StatusOK {
		t.Fatalf("the printed link answered %d, want 200", first.Code)
	}
	// Someone who read the same address out of a log gets nothing.
	second := request(t, g, "GET", "/index.html?t="+link, "127.0.0.1:8787", nil)
	if second.Code != http.StatusForbidden {
		t.Fatalf("a spent link answered %d, want 403", second.Code)
	}
	// The browser that used it first is still working.
	req := httptest.NewRequest("GET", "/api/state", nil)
	req.Host = "127.0.0.1:8787"
	req.AddCookie(first.Result().Cookies()[0])
	rec := httptest.NewRecorder()
	g.Wrap(okHandler()).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("the first visitor's session answered %d, want 200", rec.Code)
	}
}

// The printed address does not contain the value the session uses, so copying
// it out of a console does not hand anyone the session.
func TestThePrintedAddressIsNotTheSession(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	if got := handoff(t, g, "http://127.0.0.1:8787"); got == "tok" || got == "" {
		t.Fatalf("the printed token is %q, which must be neither the session nor empty", got)
	}
	if rec := request(t, g, "GET", "/api/state?t=tok", "127.0.0.1:8787", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("the session value as a query token answered %d, want 403", rec.Code)
	}
}

// Without the token there is no answer at all.
func TestARequestWithoutTheTokenIsRefused(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	for _, target := range []string{"/api/state", "/api/state?t=wrong", "/api/send"} {
		if rec := request(t, g, "POST", target, "127.0.0.1:8787", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s answered %d, want 403", target, rec.Code)
		}
	}
}

// A page on another site cannot drive this, even with the right host and the
// printed token in the URL: the browser's Origin gives it away.
func TestACrossOriginPostIsRejected(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	link := handoff(t, g, "http://127.0.0.1:8787")
	rec := request(t, g, "POST", "/api/send?t="+link, "127.0.0.1:8787", map[string]string{
		"Origin":       "https://attacker.example",
		"Content-Type": "text/plain",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a cross-origin post answered %d, want 403", rec.Code)
	}
	// Our own origin still works, and the refused request did not burn the link.
	rec = request(t, g, "POST", "/api/send?t="+link, "127.0.0.1:8787", map[string]string{
		"Origin": "http://127.0.0.1:8787",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("our own origin answered %d, want 200", rec.Code)
	}
}

// A name that resolves to loopback is not loopback.
func TestAForeignHostHeaderIsRefused(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	link := handoff(t, g, "http://127.0.0.1:8787")
	for _, host := range []string{"attacker.example", "uno.localhost.attacker.tld", "127.0.0.1:9999"} {
		if rec := request(t, g, "GET", "/api/state?t="+link, host, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("host %q answered %d, want 403", host, rec.Code)
		}
	}
}

func TestTheURLToOpenCarriesTheHandoff(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	got := g.URL("http://127.0.0.1:8787")
	if len(got) <= len("http://127.0.0.1:8787?t=") || got[:len("http://127.0.0.1:8787?t=")] != "http://127.0.0.1:8787?t=" {
		t.Fatalf("URL is %q, want the address with a token on it", got)
	}
}
