package server

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tgerr"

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
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportUpload, 12001, 40*time.Millisecond,
		fmt.Errorf("synthetic private wrapper: %w", tgerr.New(400, "FILE_PART_INVALID")))
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportThumbnail, 301, time.Second,
		&fs.PathError{Op: "open", Path: "/fixture/Private Name/user-123_7.jpg", Err: fs.ErrPermission})

	read := func(api http.Handler, path string) supportReport {
		t.Helper()
		rec := httptest.NewRecorder()
		api.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		body := rec.Body.String()
		if rec.Code != http.StatusOK || strings.Contains(body, marker) || strings.Contains(body, "Private Name") || strings.Contains(body, "synthetic private wrapper") || strings.Contains(body, "user-123_7.jpg") || strings.Contains(body, "PRIVATE_SYNTHETIC") || strings.Contains(body, "user:123") {
			t.Fatal("support response included private input or was unavailable")
		}
		for _, field := range []string{`"status"`, `"self"`, `"data_dir"`, `"sample_messages"`, `"fmt"
	"io/fs"`, `"request_id"`, `"log"`} {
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
		one.Operations.Upload.Last.Category != diag.SupportRefused || one.Operations.Upload.Last.Source != "small" ||
		one.Operations.Upload.Last.Bytes != 12001 || one.Operations.Upload.Last.RPCCode != 400 ||
		one.Operations.Upload.Last.RPCName != "FILE_PART_INVALID" {
		t.Fatal("first report did not retain useful, safe evidence")
	}
	if last := one.Operations.Thumbnail.Last; last == nil || last.Category != diag.SupportLocalIO || last.RPCCode != 0 || last.RPCName != "" {
		t.Fatal("local I/O error became a public detail")
	}
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportThumbnail, 301, time.Second,
		tgerr.New(400, "PRIVATE_SYNTHETIC_RPC_NAME"))
	unknown := read(first.api, "/api/support-report").Operations.Thumbnail.Last
	if unknown == nil || unknown.RPCCode != 400 || unknown.RPCName != "" {
		t.Fatal("unknown Telegram name was not dropped while preserving the numeric category")
	}
	if two.Counts == nil || (two.Counts.Dialogs+two.Counts.Peers) != 0 || two.Operations.Upload.Failures != 0 {
		t.Fatal("second profile inherited report values")
	}
	if safeSupportBuild(marker, supportRevision) != "unknown" || safeSupportBuild("0123abcd", supportRevision) != "0123abcd" {
		t.Fatal("build allowlist did not reject free text or removed a legitimate revision")
	}
}
