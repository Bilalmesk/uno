package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
)

func TestVaultIndexStatsRouteUsesOnlySelectedAccountAndPeer(t *testing.T) {
	makeServer := func() (*Server, *store.Store) {
		t.Helper()
		dir := t.TempDir()
		st, err := store.Open(filepath.Join(dir, "stats.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		// No manager/client: this must use only the registered local route.
		return New(config.Config{}, dir, st, nil, nil, nil), st
	}
	put := func(st *store.Store, peer, quality string, size int64) {
		t.Helper()
		if err := st.PutVaultItem(store.VaultItem{PeerKey: peer, MsgID: 7, Quality: quality, Size: size}); err != nil {
			t.Fatal(err)
		}
	}
	s, st := makeServer()
	other, otherStore := makeServer()
	put(st, "channel:1", "1080p", 1024)
	put(st, "channel:1", "720p", 0)
	put(st, "channel:2", "1080p", 9000)
	put(otherStore, "channel:1", "1080p", 8000)

	call := func(s *Server, method, search string, wantCode int, want store.VaultIndexStats) {
		t.Helper()
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(method, "/api/vault/stats"+search, nil))
		if w.Code != wantCode {
			t.Fatalf("%s %s: status %d, want %d: %s", method, search, w.Code, wantCode, w.Body.String())
		}
		if wantCode != http.StatusOK {
			return
		}
		var got store.VaultIndexStats
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got != want {
			t.Fatalf("stats for %s = %+v, %v; want %+v", search, got, err, want)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("account-local summary must not be cached by the transport")
		}
	}

	call(s, http.MethodGet, "", http.StatusBadRequest, store.VaultIndexStats{})
	call(s, http.MethodGet, "?peer=%20", http.StatusBadRequest, store.VaultIndexStats{})
	call(s, http.MethodPost, "?peer=channel%3A1", http.StatusMethodNotAllowed, store.VaultIndexStats{})
	call(s, http.MethodGet, "?peer=channel%3A1", http.StatusOK, store.VaultIndexStats{IndexedPosts: 1, IndexedVariants: 2, KnownBytes: 1024, UnknownSizeVariants: 1})
	call(s, http.MethodGet, "?peer=channel%3A2", http.StatusOK, store.VaultIndexStats{IndexedPosts: 1, IndexedVariants: 1, KnownBytes: 9000})
	call(s, http.MethodGet, "?peer=channel%3A404", http.StatusOK, store.VaultIndexStats{})
	if err := st.FinishVaultScan("channel:404", 0, 0, "vault-scan-cursor:channel:404"); err != nil {
		t.Fatal(err)
	}
	call(s, http.MethodGet, "?peer=channel%3A404", http.StatusOK, store.VaultIndexStats{ScanCompleted: true})
	call(other, http.MethodGet, "?peer=channel%3A1", http.StatusOK, store.VaultIndexStats{IndexedPosts: 1, IndexedVariants: 1, KnownBytes: 8000})

	watermark, err := st.ScanStateOf("channel:1")
	if err != nil || watermark.WatermarkID != 0 || watermark.ScannedRows != 0 {
		t.Fatalf("stats changed the scan state: %+v %v", watermark, err)
	}
}
