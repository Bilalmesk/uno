package devguard

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func okHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
}

func request(t *testing.T, g *Guard, method, url, host string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, url, nil)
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

// A request with the token and the right host is served.
func TestTheRealThingIsServed(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	rec := request(t, g, "GET", "/api/state?t=tok", "127.0.0.1:8787", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("answered %d, want 200", rec.Code)
	}
	// The token sets a cookie, so the next request does not need the query.
	req := httptest.NewRequest("GET", "/api/state", nil)
	req.Host = "127.0.0.1:8787"
	req.AddCookie(&http.Cookie{Name: CookieName, Value: "tok"})
	rec = httptest.NewRecorder()
	g.Wrap(okHandler()).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("with the cookie answered %d, want 200", rec.Code)
	}
}

// Without the token there is no answer at all.
func TestARequestWithoutTheTokenIsRefused(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	for _, url := range []string{"/api/state", "/api/state?t=wrong", "/api/send"} {
		if rec := request(t, g, "POST", url, "127.0.0.1:8787", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s answered %d, want 403", url, rec.Code)
		}
	}
}

// A page on another site cannot drive this, even with the right host and token
// in the URL: the browser's Origin gives it away.
func TestACrossOriginPostIsRejected(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	rec := request(t, g, "POST", "/api/send?t=tok", "127.0.0.1:8787", map[string]string{
		"Origin":       "https://attacker.example",
		"Content-Type": "text/plain",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a cross-origin post answered %d, want 403", rec.Code)
	}
	// Our own origin still works.
	rec = request(t, g, "POST", "/api/send?t=tok", "127.0.0.1:8787", map[string]string{
		"Origin": "http://127.0.0.1:8787",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("our own origin answered %d, want 200", rec.Code)
	}
}

// A name that resolves to loopback is not loopback.
func TestAForeignHostHeaderIsRefused(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	for _, host := range []string{"attacker.example", "uno.localhost.attacker.tld", "127.0.0.1:9999"} {
		if rec := request(t, g, "GET", "/api/state?t=tok", host, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("host %q answered %d, want 403", host, rec.Code)
		}
	}
}

func TestTheURLToOpenCarriesTheToken(t *testing.T) {
	g := New("tok", "127.0.0.1:8787")
	if got, want := g.URL("http://127.0.0.1:8787"), "http://127.0.0.1:8787?t=tok"; got != want {
		t.Fatalf("URL is %q, want %q", got, want)
	}
}
