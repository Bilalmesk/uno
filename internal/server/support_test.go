package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/diag"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestSupportReportOmitsPrivateInputs(t *testing.T) {
	const sentinel = "PRIVATE_SENTINEL"
	dir := filepath.Join(t.TempDir(), sentinel)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	const peer = "user:42"
	if err := st.UpsertPeer(store.Peer{Key: peer, ID: 42, Kind: store.KindUser, Title: sentinel, Phone: sentinel}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: peer}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 5678901, Text: sentinel, MediaJSON: sentinel}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "uno.log"), []byte(sentinel), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.DeviceName = sentinel
	hub := tg.NewHub()
	mgr := tg.New(dir, cfg, st, hub)
	mgr.RecordSupport(diag.Thumbnail, errors.New(sentinel))
	srv := New(cfg, dir, st, mgr, hub, nil).Handler()

	// A synthetic upload has no Telegram client. The identifiers, user-entered
	// MIME, and request headers must never make it into the support report.
	body := `{"peer":"user:42","caption":"PRIVATE_SENTINEL","mime":"PRIVATE_SENTINEL","filename":"PRIVATE_SENTINEL","data_b64":"eA=="}`
	req := httptest.NewRequest(http.MethodPost, "/api/upload-b64", strings.NewReader(body))
	req.Header.Set("X-Request-Id", sentinel)
	upload := httptest.NewRecorder()
	srv.ServeHTTP(upload, req)
	if upload.Code != http.StatusServiceUnavailable {
		t.Fatalf("offline upload: status %d", upload.Code)
	}

	w := httptest.NewRecorder()
	srv.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/diagnostics", nil))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("support report: status %d", w.Code)
	}
	for _, denied := range []string{sentinel, peer, "5678901", "sample_messages", "\"status\"", "data_dir", "request_id", "log_path", "mime"} {
		if strings.Contains(w.Body.String(), denied) {
			t.Fatalf("support body included forbidden field/value %q", denied)
		}
	}
	var report supportReport
	if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if report.Schema != 1 || !report.CountsReady || report.Dialogs != 1 || report.Peers != 1 ||
		report.Operations.Upload.LastFailure != diag.Offline || report.Operations.Thumbnail.LastFailure != diag.Unknown {
		t.Fatalf("safe support counters not retained: %+v", report)
	}
	log := httptest.NewRecorder()
	srv.ServeHTTP(log, httptest.NewRequest(http.MethodGet, "/api/log", nil))
	if strings.Contains(log.Body.String(), sentinel) {
		t.Fatal("raw log can be read from the support HTTP router")
	}
}
