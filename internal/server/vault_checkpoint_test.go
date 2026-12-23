package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestVaultCatalogueExposesOnlyValidatedResumeFlag(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	hub := tg.NewHub()
	s := &Server{st: st, mgr: tg.New(dir, config.Config{}, st, hub)} // never started
	const peer, key = "channel:9", "vault-scan-cursor:channel:9"
	if err := st.FinishVaultScan(peer, 100, 1, key); err != nil {
		t.Fatal(err)
	}
	check := func(p, raw string, want bool) {
		t.Helper()
		if err := st.PutKV(key, raw); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		s.handleVault(w, httptest.NewRequest(http.MethodGet, "/api/vault?peer="+p, nil))
		var response struct {
			Resume *bool           `json:"resume_available"`
			Scan   store.ScanState `json:"scan"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &response) != nil ||
			response.Resume == nil || *response.Resume != want || response.Scan.PeerKey != p {
			t.Fatalf("unexpected response: status=%d body=%s", w.Code, w.Body.String())
		}
		if raw != "" && strings.Contains(w.Body.String(), raw) {
			t.Fatal("opaque cursor leaked into UI response")
		}
	}
	check(peer, "150:100:200", true)
	check(peer, "150:99:200", false)
	check("channel:10", "150:100:200", false)
	check(peer, "", false)
}
