package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/diag"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestSupportResponseHasOnlyBoundedCurrentProfileFields(t *testing.T) {
	type fixture struct {
		st  *store.Store
		mgr *tg.Manager
		api http.Handler
	}
	create := func() fixture {
		dir := t.TempDir()
		st, err := store.Open(filepath.Join(dir, "cache.db"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		cfg, hub := config.Default(), tg.NewHub()
		mgr := tg.New(dir, cfg, st, hub) // Never started: no Telegram connection.
		return fixture{st, mgr, New(cfg, dir, st, mgr, hub, nil).Handler()}
	}
	first, other := create(), create()
	const marker = "synthetic profile private value"
	peer := store.Peer{Key: "user:123", ID: 123, Kind: store.KindUser, Title: marker}
	if err := first.st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	if err := first.st.TouchDialog(peer.Key, 1, 1, 0); err != nil {
		t.Fatal(err)
	}
	// The error text is Telegram's, not the user's: it is what names the
	// refusal, so it travels, masked. The marker stays the private value the
	// report must never carry.
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportUpload, "user:123", 12001, 40*time.Millisecond,
		errors.New("FILE_PART_INVALID: refused at https://cdn.example/file/AQAD1234567890abcdefg/x.png"))

	read := func(api http.Handler, path string) supportReport {
		t.Helper()
		rec := httptest.NewRecorder()
		api.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		body := rec.Body.String()
		if rec.Code != http.StatusOK || strings.Contains(body, marker) || strings.Contains(body, "AQAD1234567890abcdefg") || strings.Contains(body, "user:123") {
			t.Fatal("support response included private input or was unavailable")
		}
		for _, field := range []string{`"status"`, `"self"`, `"data_dir"`, `"sample_messages"`, `"errors"`, `"request_id"`, `"log"`} {
			if strings.Contains(body, field) {
				t.Fatalf("response exposed a disallowed field: %s", field)
			}
		}
		var out supportReport
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Schema != 1 {
			t.Fatalf("invalid typed report: %v", err)
		}
		return out
	}
	one, two := read(first.api, "/api/support-report"), read(other.api, "/api/support-report")
	_ = read(first.api, "/api/diagnostics") // The compatibility path is typed too.
	if one.Counts == nil || one.Counts.Dialogs != 1 || one.Counts.Peers != 1 || one.Operations.Upload.Last == nil ||
		one.Operations.Upload.Last.Category != diag.SupportUnknown || one.Operations.Upload.Last.Source != "small" ||
		len(one.Operations.Upload.Last.Chat) != 8 || one.Operations.Upload.Last.Bytes != 12001 ||
		!strings.Contains(one.Operations.Upload.Last.Error, "FILE_PART_INVALID") {
		t.Fatal("first report did not retain useful, safe evidence")
	}
	if two.Counts == nil || (two.Counts.Dialogs+two.Counts.Peers) != 0 || two.Operations.Upload.Failures != 0 {
		t.Fatal("second profile inherited report values")
	}
	if safeSupportBuild(marker, supportRevision) != "unknown" || safeSupportBuild("0123abcd", supportRevision) != "0123abcd" {
		t.Fatal("build allowlist did not reject free text or removed a legitimate revision")
	}
}
