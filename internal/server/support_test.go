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
	// A refusal Telegram named travels as redacted text plus its allowlisted
	// code and name, so a known refusal is countable and an unknown one still
	// says what it was. What must never travel: the wrapper around it, a local
	// path that names the file by a chat's name, a server-supplied refusal name
	// the allowlist does not know, a media URL's path, or the peer itself.
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportUpload, "user:123", 12001, 40*time.Millisecond,
		fmt.Errorf("synthetic private wrapper: %w", tgerr.New(400, "FILE_PART_INVALID")))
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportThumbnail, "user:123", 301, time.Second,
		&fs.PathError{Op: "open", Path: "/fixture/Private Name/user-123_7.jpg", Err: fs.ErrPermission})

	read := func(api http.Handler, path string) supportReport {
		t.Helper()
		rec := httptest.NewRecorder()
		api.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		body := rec.Body.String()
		if rec.Code != http.StatusOK || strings.Contains(body, marker) || strings.Contains(body, "AQAD1234567890abcdefg") || strings.Contains(body, "user:123") {
			t.Fatal("support response included private input or was unavailable")
		}
		for _, private := range []string{"Private Name", "user-123_7.jpg", "/fixture"} {
			if strings.Contains(body, private) {
				t.Fatalf("support response carried a private value: %s", private)
			}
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
	upload := one.Operations.Upload.Last
	if one.Counts == nil || one.Counts.Dialogs != 1 || one.Counts.Peers != 1 || upload == nil ||
		upload.Category != diag.SupportRefused || upload.Source != "small" ||
		len(upload.Chat) != 8 || upload.Bytes != 12001 ||
		!strings.Contains(upload.Error, "FILE_PART_INVALID") ||
		upload.RPCCode != 400 || upload.RPCName != "FILE_PART_INVALID" {
		t.Fatal("first report did not retain useful, safe evidence")
	}
	thumb := one.Operations.Thumbnail.Last
	if thumb == nil || thumb.Category != diag.SupportUnknown || thumb.RPCCode != 0 || thumb.RPCName != "" ||
		!strings.Contains(thumb.Error, "permission denied") || !strings.Contains(thumb.Error, "<redacted path>") {
		t.Fatal("a local failure lost its reason or gained a typed refusal it did not have")
	}
	// A refusal name the allowlist does not know never reaches the typed field,
	// and its code still does. The redacted text keeps the name, because that is
	// the only place a failure nobody anticipated can be diagnosed.
	first.mgr.RecordSupport(first.mgr.SupportGeneration(), diag.SupportUpload, "user:123", 900, time.Second,
		tgerr.New(400, "PRIVATE_SYNTHETIC_RPC_NAME"))
	unknown := read(first.api, "/api/support-report").Operations.Upload.Last
	if unknown == nil || unknown.RPCCode != 400 || unknown.RPCName != "" ||
		!strings.Contains(unknown.Error, "PRIVATE_SYNTHETIC_RPC_NAME") {
		t.Fatal("an unknown refusal name was typed, or its code or its reason was lost")
	}
	if two.Counts == nil || (two.Counts.Dialogs+two.Counts.Peers) != 0 || two.Operations.Upload.Failures != 0 {
		t.Fatal("second profile inherited report values")
	}
	if safeSupportBuild(marker, supportRevision) != "unknown" || safeSupportBuild("0123abcd", supportRevision) != "0123abcd" {
		t.Fatal("build allowlist did not reject free text or removed a legitimate revision")
	}
}
