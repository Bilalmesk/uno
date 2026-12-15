package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/accountset"
	"uno/internal/tg"
)

func TestDesktopSupportRoutesFailClosedWithoutAnActiveSignedInProfile(t *testing.T) {
	events := tg.NewHub()
	router, err := accountset.New(t.TempDir(), prepareAccount, events)
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()

	call := func(path, scope string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set(accountset.ScopeHeader, scope)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	b := call("/api/accounts/bootstrap", "")
	var active accountset.Snapshot
	if err := json.Unmarshal(b.Body.Bytes(), &active); err != nil || active.Scope == "" {
		t.Fatalf("did not get an actual desktop scope: %v", err)
	}
	for _, path := range []string{"/api/support-report", "/api/diagnostics"} {
		for _, scope := range []string{"", strings.Repeat("z", 32), active.Scope} {
			w := call(path, scope)
			if w.Code != http.StatusConflict || strings.Contains(w.Body.String(), `"schema"`) ||
				strings.Contains(w.Body.String(), `"operations"`) {
				t.Fatalf("%s leaked a report before scope and sign-in were verified: %d", path, w.Code)
			}
		}
	}
}
