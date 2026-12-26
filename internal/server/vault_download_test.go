package server

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/download"
	"uno/internal/store"
)

func TestVaultDownloadUsesExactIndexedIdentity(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "vault.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const id int64 = 9007199254740993
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "channel:5", MsgID: 12, Quality: "576p", FileID: id, Size: 925000000,
	}); err != nil {
		t.Fatal(err)
	}
	// Simulate a queue row made by an earlier renderer with the rounded ID.
	// Re-queueing the indexed item must repair its identity without replacing
	// the file path (the worker still checks any existing verified prefix).
	legacyID, err := st.EnqueueDownload(store.Download{
		MediaID: MediaID("channel:5", 12), PeerKey: "channel:5", MsgID: 12, Variant: "576p",
		FileID: id - 1, Size: 925000000, State: store.DownloadFailed, Path: filepath.Join(dir, "legacy.part"),
	})
	if err != nil {
		t.Fatal(err)
	}

	s := &Server{st: st, dir: dir}
	call := func(body string, code int) {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download", strings.NewReader(body)))
		if w.Code != code {
			t.Fatalf("got status %d; want %d: %s", w.Code, code, w.Body.String())
		}
	}
	call(`{"peer":"channel:5","msg_id":12,"variant":"720p","file_id":9007199254740992,"name":"Example"}`, http.StatusNotFound)
	call(`{"peer":"channel:6","msg_id":12,"variant":"576p","file_id":9007199254740992,"name":"Example"}`, http.StatusNotFound)
	call(`{"peer":"channel:5","msg_id":12,"variant":"576p","file_id":9007199254740992,"size":9,"name":"Example"}`, http.StatusOK)

	rows, err := st.Downloads()
	if err != nil || len(rows) != 1 || rows[0].ID != legacyID ||
		rows[0].FileID != id || rows[0].Size != 925000000 || rows[0].Path != filepath.Join(dir, "legacy.part") ||
		rows[0].State != store.DownloadQueued {
		t.Fatalf("queue used renderer metadata rather than index: %#v, %v", rows, err)
	}
}

func TestVaultDownloadKeepsSanitizedNameInsideItsIdentityFolder(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "vault.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const id int64 = 9007199254740993
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "channel:5", MsgID: 12, Quality: "576p", FileID: id, Size: 925000000,
	}); err != nil {
		t.Fatal(err)
	}
	s := &Server{st: st, dir: dir}
	w := httptest.NewRecorder()
	body := `{"peer":"channel:5","msg_id":12,"variant":"576p","name":"../../Episode .. 1"}`
	s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download", strings.NewReader(body)))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	rows, err := st.Downloads()
	want := filepath.Join(dir, "downloads", "doc-9007199254740993", "Episode .. 1.576p.part")
	if err != nil || len(rows) != 1 || rows[0].Path != want {
		t.Fatalf("queued %#v, want path %q (err %v)", rows, want, err)
	}
	if info, err := os.Stat(filepath.Dir(want)); err != nil || !info.IsDir() {
		t.Fatalf("identity folder was not prepared inside downloads: %v", err)
	}
}

// A job saved with a parent-segment caption keeps its saved path, file name
// and partial across Resume and a fresh Vault request. The fresh caption
// computes a different destination; the job must stay on its saved path.
func TestVaultResumeKeepsSavedPathForParentSegmentName(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "vault.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const id int64 = 9007199254740993
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "channel:5", MsgID: 12, Quality: "576p", FileID: id, Size: 925000000,
	}); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "downloads", "doc-9007199254740993", "Episode .. 1.576p.part")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o700); err != nil {
		t.Fatal(err)
	}
	queuedID, err := st.EnqueueDownload(store.Download{
		MediaID: MediaID("channel:5", 12), PeerKey: "channel:5", MsgID: 12, Variant: "576p",
		FileID: id, Size: 925000000, FileName: "Episode .. 1", Path: legacy, State: store.DownloadPaused,
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{st: st, dir: dir}
	action := func(body string) {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleDownloadAction(w, httptest.NewRequest(http.MethodPost, "/api/downloads/action", strings.NewReader(body)))
		if w.Code != http.StatusOK {
			t.Fatalf("action status=%d body=%s", w.Code, w.Body.String())
		}
	}
	action(fmt.Sprintf(`{"id":%d,"action":"resume"}`, queuedID))
	rows, err := st.Downloads()
	if err != nil || len(rows) != 1 || rows[0].ID != queuedID || rows[0].Path != legacy ||
		rows[0].State != store.DownloadQueued {
		t.Fatalf("Resume switched the saved path: %#v, %v", rows, err)
	}
	action(fmt.Sprintf(`{"id":%d,"action":"pause"}`, queuedID))
	w := httptest.NewRecorder()
	s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download",
		strings.NewReader(`{"peer":"channel:5","msg_id":12,"variant":"576p","name":"../../Episode .. 2"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	rows, err = st.Downloads()
	fresh := filepath.Join(dir, "downloads", "doc-9007199254740993", "Episode .. 2.576p.part")
	if err != nil || len(rows) != 1 || rows[0].ID != queuedID || rows[0].Path != legacy ||
		rows[0].FileName != "Episode .. 1" || rows[0].State != store.DownloadQueued {
		t.Fatalf("fresh request switched the saved path: %#v, %v", rows, err)
	}
	if _, err := os.Stat(fresh); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("queued request created the fresh destination %q: %v", fresh, err)
	}
}

func TestVaultDownloadCannotRebindActiveOrVerifiedJob(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "vault.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const peer = "channel:5"
	const size = int64(925000000)
	const oldFile, newFile = int64(9007199254740993), int64(9007199254740995)
	if err := st.PutVaultItem(store.VaultItem{PeerKey: peer, MsgID: 12, Quality: "576p", FileID: newFile, Size: size}); err != nil {
		t.Fatal(err)
	}
	id, err := st.EnqueueDownload(store.Download{MediaID: MediaID(peer, 12), PeerKey: peer, MsgID: 12,
		Variant: "576p", FileID: oldFile, Size: size, Path: filepath.Join(dir, "original.part")})
	if err != nil {
		t.Fatal(err)
	}
	dl, ok, err := st.ClaimNextDownload(1)
	if err != nil || !ok || dl.ID != id {
		t.Fatalf("claim: %+v, %v, %v", dl, ok, err)
	}
	s := &Server{st: st, dir: dir}
	check := func(state string) {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download", strings.NewReader(`{"peer":"channel:5","msg_id":12,"variant":"576p","name":"Episode"}`)))
		got, ok, err := st.GetDownload(id)
		if w.Code != http.StatusConflict || err != nil || !ok || got.State != state || got.FileID != oldFile || got.Path != dl.Path {
			t.Fatalf("existing %s job was rebound: %d %#v %v", state, w.Code, got, err)
		}
	}
	check(store.DownloadRunning)
	if !st.DownloadRunCurrent(dl) {
		t.Fatal("replacement disturbed the current claim")
	}
	digest := sha256.Sum256(nil)
	if err := st.SaveDownloadCheckpoint(dl, store.DownloadCheckpoint{DocumentID: oldFile, Size: size, PartSize: download.PartSize, Digest: digest[:]}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDownloadState(id, store.DownloadFailed, "fixture failure", 0); err != nil {
		t.Fatal(err)
	}
	check(store.DownloadFailed)
	if err := st.SetDownloadState(id, store.DownloadDone, "", 0); err != nil {
		t.Fatal(err)
	}
	check(store.DownloadDone)
}

// A Vault download lands in the folder this person chose in Settings, and in the
// app's own downloads folder when they have not chosen one. It is the same
// choice the shell applies to a video saved from a chat.
func TestVaultDownloadUsesTheChosenDownloadFolder(t *testing.T) {
	dir := t.TempDir()
	chosen := filepath.Join(t.TempDir(), "Chosen Folder")
	if err := os.MkdirAll(chosen, 0o700); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "vault.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	// Two episodes, because queueing the same one twice is deliberately the same
	// row: the second download is a different item, not a second copy.
	for _, item := range []struct {
		msgID  int
		fileID int64
	}{{12, 7001}, {13, 7002}} {
		if err := st.PutVaultItem(store.VaultItem{
			PeerKey: "channel:5", MsgID: item.msgID, Quality: "576p", FileID: item.fileID, Size: 925000000,
		}); err != nil {
			t.Fatal(err)
		}
	}
	s := &Server{st: st, dir: dir}
	queue := func(name string, msgID int, fileID int64) store.Download {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download",
			strings.NewReader(fmt.Sprintf(`{"peer":"channel:5","msg_id":%d,"variant":"576p","file_id":%d,"name":%q}`, msgID, fileID, name))))
		if w.Code != http.StatusOK {
			t.Fatalf("queueing %s: status %d: %s", name, w.Code, w.Body.String())
		}
		rows, err := st.Downloads()
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			if strings.Contains(row.Path, name) {
				return row
			}
		}
		t.Fatalf("no queue row for %s: %#v", name, rows)
		return store.Download{}
	}

	// No choice recorded: the app's own folder, as before.
	if got := queue("Before", 12, 7001); !strings.HasPrefix(got.Path, filepath.Join(dir, "downloads")+string(filepath.Separator)) {
		t.Fatalf("path = %q, want the app's downloads folder", got.Path)
	}

	// A chosen folder is where the next one lands.
	// Encoded rather than pasted in: a Windows path's backslashes are a JSON
	// escape waiting to happen.
	raw, err := json.Marshal(map[string]any{"always_ask": false, "folder": chosen})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, download.PreferencesFile), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	after := queue("After", 13, 7002)
	if !strings.HasPrefix(after.Path, chosen+string(filepath.Separator)) {
		t.Fatalf("path = %q, want the chosen folder %q", after.Path, chosen)
	}

	// A row already queued keeps the destination it was queued with. Changing the
	// preference does not move a download that is already on its way.
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "channel:5", MsgID: 14, Quality: "576p", FileID: 7003, Size: 925000000,
	}); err != nil {
		t.Fatal(err)
	}
	frozen := queue("Frozen", 14, 7003)
	back, err := json.Marshal(map[string]any{"always_ask": true, "folder": nil})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, download.PreferencesFile), back, 0o600); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Downloads()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if strings.Contains(row.Path, "Frozen") && row.Path != frozen.Path {
			t.Fatalf("a queued download moved from %q to %q", frozen.Path, row.Path)
		}
	}

	// A chosen folder that is gone is a clear failure, not a quiet change of
	// destination: nothing new is queued and the request says why.
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "channel:5", MsgID: 15, Quality: "576p", FileID: 7004, Size: 925000000,
	}); err != nil {
		t.Fatal(err)
	}
	gone := filepath.Join(t.TempDir(), "Gone Folder")
	missing, err := json.Marshal(map[string]any{"always_ask": false, "folder": gone})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, download.PreferencesFile), missing, 0o600); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	s.handleVaultDownload(w, httptest.NewRequest(http.MethodPost, "/api/vault/download",
		strings.NewReader(`{"peer":"channel:5","msg_id":15,"variant":"576p","file_id":7004,"name":"Refused"}`)))
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "no longer available") {
		t.Fatalf("status %d: %s, want a conflict saying the folder is gone", w.Code, w.Body.String())
	}
	rows, err = st.Downloads()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if strings.Contains(row.Path, "Refused") {
			t.Fatalf("a download was queued into a folder that is gone: %#v", row)
		}
	}
}
