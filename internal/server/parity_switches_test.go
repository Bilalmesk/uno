package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// parityServer is a server over a real manager with a real local store and no
// Telegram connection: every switch here is stored locally, so this is the
// whole path a save takes except the network.
func parityServer(t *testing.T) http.Handler {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := tg.New(t.TempDir(), config.Config{}, st, tg.NewHub())
	return New(config.Config{}, "", st, mgr, tg.NewHub(), nil).Handler()
}

func call(t *testing.T, h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
	return rec
}

// The untouched state: nothing is spoofed and no proxy is set until chosen.
func TestTheNewSwitchesStartAtTheirDefaults(t *testing.T) {
	h := parityServer(t)
	rec := call(t, h, http.MethodGet, "/api/client-identity", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"as_android":false`) {
		t.Fatalf("GET client identity = %d %s, want 200 with the switch off", rec.Code, rec.Body.String())
	}
	rec = call(t, h, http.MethodGet, "/api/proxy", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"enabled":false`) {
		t.Fatalf("GET proxy = %d %s, want 200 with no proxy", rec.Code, rec.Body.String())
	}
}

// A choice is stored and read back through the routes the page uses.
func TestTheClientStringChoiceRoundTrips(t *testing.T) {
	h := parityServer(t)
	rec := call(t, h, http.MethodPost, "/api/client-identity", `{"as_android":true}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"as_android":true`) {
		t.Fatalf("POST client identity = %d %s", rec.Code, rec.Body.String())
	}
	rec = call(t, h, http.MethodGet, "/api/client-identity", "")
	if !strings.Contains(rec.Body.String(), `"as_android":true`) {
		t.Fatalf("GET after the save = %s, want the choice kept", rec.Body.String())
	}
}

func TestTheClientStringRouteRefusesABadBody(t *testing.T) {
	h := parityServer(t)
	if rec := call(t, h, http.MethodPost, "/api/client-identity", `{"as_android":`); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad body = %d, want 400", rec.Code)
	}
}

// A half-typed proxy can be saved while it is off; one that is being switched
// on has to be usable, and the refusal is a 400 the page can show in the field.
func TestTheProxyRouteSavesWhatItCanUseAndRefusesWhatItCannot(t *testing.T) {
	h := parityServer(t)
	rec := call(t, h, http.MethodPost, "/api/proxy", `{"enabled":false,"kind":"mtproxy","address":""}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("saving a switched-off partial proxy = %d %s, want 200", rec.Code, rec.Body.String())
	}
	rec = call(t, h, http.MethodPost, "/api/proxy", `{"enabled":true,"kind":"mtproxy","address":"proxy.example:443","secret":""}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("enabling a proxy with no secret = %d %s, want 400", rec.Code, rec.Body.String())
	}
	rec = call(t, h, http.MethodPost, "/api/proxy", `{"enabled":true,"kind":"mtproxy","address":"proxy.example:443","secret":"AQIDBAUGBwgJCgsMDQ4PEA"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("enabling a usable proxy = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if rec := call(t, h, http.MethodGet, "/api/proxy", ""); !strings.Contains(rec.Body.String(), `"enabled":true`) {
		t.Fatalf("GET after the save = %s, want the proxy kept", rec.Body.String())
	}
}

// A bad effect id is refused before anything is sent, which is the only effect
// check a server test can reach without a Telegram connection.
func TestASendWithABadEffectIsRefused(t *testing.T) {
	h := parityServer(t)
	rec := call(t, h, http.MethodPost, "/api/send", `{"peer":"user:1","text":"hi","effect":-5}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("send with a negative effect = %d %s, want 400", rec.Code, rec.Body.String())
	}
}

// With no connection the effects list is a gateway error, not an empty list
// that would read as "Telegram offers nothing".
func TestTheEffectsListWithoutAConnectionIsAnError(t *testing.T) {
	h := parityServer(t)
	if rec := call(t, h, http.MethodGet, "/api/effects", ""); rec.Code != http.StatusBadGateway {
		t.Fatalf("GET effects = %d %s, want 502", rec.Code, rec.Body.String())
	}
}
