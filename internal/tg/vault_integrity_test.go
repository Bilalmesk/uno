package tg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/download"
	"uno/internal/store"
)

// These tests isolate byte integrity and publication from source lookup.
func downloadIntegrityFixture(m *Manager, ctx context.Context, dl store.Download, progress func(int64, int64), builder downloadBuilder) (vaultDownloadResult, error) {
	return m.downloadAttachment(ctx, dl, progress, builder, func(_ context.Context, d store.Download) (MediaInfo, error) {
		var info MediaInfo
		msg, err := m.st.GetMessage(d.PeerKey, d.MsgID)
		if err != nil {
			return info, err
		}
		err = json.Unmarshal([]byte(msg.MediaJSON), &info)
		return info, err
	}, nil)
}

type integrityMemorySource struct {
	memoryFile
	mu      sync.Mutex
	offsets []int64
	filter  func(context.Context, int64) error
}

func (f *integrityMemorySource) UploadGetFile(ctx context.Context, req *tg.UploadGetFileRequest) (tg.UploadFileClass, error) {
	f.mu.Lock()
	f.offsets = append(f.offsets, req.Offset)
	f.mu.Unlock()
	if f.filter != nil {
		if err := f.filter(ctx, req.Offset); err != nil {
			return nil, err
		}
	}
	return f.memoryFile.UploadGetFile(ctx, req)
}
func (f *integrityMemorySource) builder(loc tg.InputFileLocationClass) *downloader.Builder {
	return downloader.NewDownloader().Download(f, loc)
}

func openIntegrityStore(t *testing.T, dir string) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(dir, "resume.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func setIntegrityDocument(t *testing.T, st *store.Store, docID int64, size int) {
	t.Helper()
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:17", MsgID: 5,
		MediaJSON: fmt.Sprintf(`{"kind":"document","doc_id":%d,"file_ref":"AQ==","size":%d}`, docID, size),
	}); err != nil {
		t.Fatal(err)
	}
}

func queuedIntegrityJob(t *testing.T, st *store.Store, dir string, size int) store.Download {
	t.Helper()
	setIntegrityDocument(t, st, 7, size)
	id, err := st.EnqueueDownload(store.Download{MediaID: "channel:17:5", PeerKey: "channel:17", MsgID: 5,
		Size: int64(size), Path: filepath.Join(dir, "fixture.part")})
	if err != nil {
		t.Fatal(err)
	}
	dl := claimIntegrityJob(t, st)
	if dl.ID != id {
		t.Fatal("claimed the wrong test row")
	}
	return dl
}

func claimIntegrityJob(t *testing.T, st *store.Store) store.Download {
	t.Helper()
	dl, ok, err := st.ClaimNextDownload(time.Now().Unix())
	if !ok || err != nil {
		t.Fatalf("claim: %v, %v", ok, err)
	}
	return dl
}

func TestVaultResumeRereadsMissingFirstPartAfterHigherOffset(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st, hub: NewHub()}
	data := bytes.Repeat([]byte{91}, download.MinParallelSize+3)
	dl := queuedIntegrityJob(t, st, dir, len(data))
	interrupt := errors.New("synthetic interruption after writing a later part")
	abort := make(chan struct{})
	var once sync.Once
	src := &integrityMemorySource{memoryFile: memoryFile{data: data}, filter: func(ctx context.Context, off int64) error {
		if off == 0 {
			select {
			case <-abort:
				return interrupt
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	}}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	result, err := downloadIntegrityFixture(m, ctx, dl, func(done, _ int64) {
		if done > 0 {
			once.Do(func() { close(abort) })
		}
	}, src.builder)
	if !errors.Is(err, interrupt) || result.Bytes != 0 {
		t.Fatalf("aggregate bytes became a false checkpoint: %+v %v", result, err)
	}
	fi, err := os.Stat(dl.Path)
	if err != nil || fi.Size() < 2*download.PartSize {
		t.Fatalf("fixture did not create a higher-offset write: %v %v", fi, err)
	}
	cp, ok, err := st.DownloadCheckpoint(dl)
	if !ok || err != nil || cp.Prefix != 0 || cp.DocumentID != 7 {
		t.Fatalf("unexpected durable checkpoint: %+v, %v, %v", cp, ok, err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = openIntegrityStore(t, dir)
	m.st = st
	if _, err := st.RequeueRunning(); err != nil {
		t.Fatal(err)
	}
	dl = claimIntegrityJob(t, st)
	memory := &integrityMemorySource{memoryFile: memoryFile{data: data}}
	result, err = downloadIntegrityFixture(m, t.Context(), dl, nil, memory.builder)
	if err != nil || result.Bytes != int64(len(data)) {
		t.Fatalf("verified resume: %+v, %v", result, err)
	}
	firstFetched := false
	for _, offset := range memory.offsets {
		firstFetched = firstFetched || offset == 0
	}
	got, err := os.ReadFile(dl.Path)
	if !firstFetched || err != nil || !bytes.Equal(got, data) {
		t.Fatalf("resume skipped the missing beginning or mixed bytes: first=%v len=%d err=%v", firstFetched, len(got), err)
	}
}

func TestVaultResumeBindsSourceAndValidatesSavedBytes(t *testing.T) {
	for _, mode := range []string{"same-size replacement", "unknown source identity", "changed part geometry", "changed prefix bytes", "valid prefix"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			st := openIntegrityStore(t, dir)
			m := &Manager{st: st, hub: NewHub()}
			data := bytes.Repeat([]byte{31}, 2*download.PartSize+7)
			dl := queuedIntegrityJob(t, st, dir, len(data))
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			source := &integrityMemorySource{memoryFile: memoryFile{data: data}, filter: func(ctx context.Context, off int64) error {
				if off != 0 {
					<-ctx.Done()
					return ctx.Err()
				}
				return nil
			}}
			if result, err := downloadIntegrityFixture(m, ctx, dl, func(n, _ int64) {
				if n == download.PartSize {
					cancel()
				}
			}, source.builder); !errors.Is(err, context.Canceled) || result.Bytes != download.PartSize {
				t.Fatalf("first contiguous part was not saved: %+v %v", result, err)
			}
			cp, ok, err := st.DownloadCheckpoint(dl)
			if err != nil || !ok || cp.Prefix != download.PartSize {
				t.Fatalf("missing saved checkpoint: %+v %v %v", cp, ok, err)
			}
			if err := st.Close(); err != nil {
				t.Fatal(err)
			}
			st = openIntegrityStore(t, dir)
			m.st = st
			if _, err := st.RequeueRunning(); err != nil {
				t.Fatal(err)
			}
			dl = claimIntegrityJob(t, st)
			switch mode {
			case "same-size replacement":
				setIntegrityDocument(t, st, 13, len(data))
			case "unknown source identity":
				setIntegrityDocument(t, st, 0, len(data))
			case "changed part geometry":
				cp.PartSize = download.PartSize / 2
				if err := st.SaveDownloadCheckpoint(dl, cp); err != nil {
					t.Fatal(err)
				}
			case "changed prefix bytes":
				f, err := os.OpenFile(dl.Path, os.O_WRONLY, 0o600)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := f.WriteAt([]byte{17}, 11); err != nil {
					t.Fatal(err)
				}
				if err := f.Close(); err != nil {
					t.Fatal(err)
				}
			}
			before, err := os.ReadFile(dl.Path)
			if err != nil {
				t.Fatal(err)
			}
			fixture := &integrityMemorySource{memoryFile: memoryFile{data: data}}
			result, err := downloadIntegrityFixture(m, t.Context(), dl, nil, fixture.builder)
			after, readErr := os.ReadFile(dl.Path)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if mode == "valid prefix" {
				if err != nil || result.Bytes != int64(len(data)) || !bytes.Equal(after, data) ||
					len(fixture.offsets) != 2 || fixture.offsets[0] != download.PartSize {
					t.Fatalf("good resume failed: %+v %v offsets %v", result, err, fixture.offsets)
				}
			} else if !errors.Is(err, errVaultPartial) || len(fixture.offsets) != 0 || !bytes.Equal(before, after) {
				t.Fatalf("unverifiable partial changed or contacted source: %v offsets %v", err, fixture.offsets)
			}
		})
	}
}

// A partial and checkpoint saved before SafeName collapsed ".." stay valid
// across the upgrade. Resume must verify and continue the saved path instead of
// starting over at the freshly sanitized destination.
func TestVaultResumeKeepsPreUpgradePathAndVerifiedPrefix(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st, hub: NewHub()}
	q := &Queue{m: m}
	data := bytes.Repeat([]byte{73}, 2*download.PartSize+17)
	setIntegrityDocument(t, st, 7, len(data))
	downloadsDir := filepath.Join(dir, "downloads")
	legacy := filepath.Join(downloadsDir, "doc-7", "Episode .. 1.576p.part")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o700); err != nil {
		t.Fatal(err)
	}
	id, err := st.EnqueueDownload(store.Download{
		MediaID: "channel:17|5", PeerKey: "channel:17", MsgID: 5, Variant: "576p",
		FileID: 7, Size: int64(len(data)), FileName: "Episode .. 1", Path: legacy,
	})
	if err != nil {
		t.Fatal(err)
	}
	dl := claimIntegrityJob(t, st)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	first := &integrityMemorySource{memoryFile: memoryFile{data: data}, filter: func(ctx context.Context, off int64) error {
		if off != 0 {
			<-ctx.Done()
			return ctx.Err()
		}
		return nil
	}}
	if result, err := downloadIntegrityFixture(m, ctx, dl, func(n, _ int64) {
		if n == download.PartSize {
			cancel()
		}
	}, first.builder); !errors.Is(err, context.Canceled) || result.Bytes != download.PartSize {
		t.Fatalf("pre-upgrade run did not keep its first part: %+v %v", result, err)
	}
	if cp, ok, err := st.DownloadCheckpoint(dl); err != nil || !ok || cp.Prefix != download.PartSize {
		t.Fatalf("pre-upgrade checkpoint missing: %+v %v %v", cp, ok, err)
	}
	// Restart after the upgrade: startup requeues the interrupted claim, and a
	// fresh Vault request supplies the now-sanitized display name and path.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = openIntegrityStore(t, dir)
	m.st = st
	if _, err := st.RequeueRunning(); err != nil {
		t.Fatal(err)
	}
	sanitized := download.Path(downloadsDir, "channel:17|5", 7, "Episode .. 1", "576p")
	if sanitized == legacy || strings.Contains(filepath.Base(sanitized), "..") {
		t.Fatalf("fixture does not name a sanitized destination: %q", sanitized)
	}
	again, err := st.EnqueueDownload(store.Download{
		MediaID: "channel:17|5", PeerKey: "channel:17", MsgID: 5, Variant: "576p",
		FileID: 7, Size: int64(len(data)), FileName: download.SafeName("Episode .. 1"), Path: sanitized,
	})
	if err != nil || again != id {
		t.Fatalf("re-queue created another job: %d %v", again, err)
	}
	dl = claimIntegrityJob(t, st)
	if dl.ID != id || dl.Path != legacy {
		t.Fatalf("upgrade switched the resume path: %+v", dl)
	}
	rest := &integrityMemorySource{memoryFile: memoryFile{data: data}}
	q.runDownload(t.Context(), dl, func(ctx context.Context, active store.Download, progress func(int64, int64)) (vaultDownloadResult, error) {
		return downloadIntegrityFixture(m, ctx, active, progress, rest.builder)
	})
	final := strings.TrimSuffix(legacy, ".part")
	finished, ok, err := st.GetDownload(id)
	got, readErr := os.ReadFile(final)
	if !ok || err != nil || finished.State != store.DownloadDone || finished.Path != legacy ||
		readErr != nil || !bytes.Equal(got, data) {
		t.Fatalf("resume did not finish at the saved path: %+v, ok=%v, err=%v, read=%v, len=%d", finished, ok, err, readErr, len(got))
	}
	if len(rest.offsets) == 0 || rest.offsets[0] != download.PartSize {
		t.Fatalf("resume did not continue at the verified prefix: %v", rest.offsets)
	}
	for _, offset := range rest.offsets {
		if offset == 0 {
			t.Fatalf("resume re-fetched bytes already covered by the saved checkpoint: %v", rest.offsets)
		}
	}
	for _, p := range []string{sanitized, strings.TrimSuffix(sanitized, ".part"), legacy} {
		if _, err := os.Stat(p); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("resume left or created %q: %v", p, err)
		}
	}
}

func TestVaultLeavesLegacyFileAndCannotPublishPausedOrReplaceOutput(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st, hub: NewHub()}
	q := &Queue{m: m}
	dl := queuedIntegrityJob(t, st, dir, 3)
	if err := os.WriteFile(dl.Path, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	fixture := &integrityMemorySource{memoryFile: memoryFile{data: []byte("new")}}
	if _, err := downloadIntegrityFixture(m, t.Context(), dl, nil, fixture.builder); !errors.Is(err, errVaultPartial) || len(fixture.offsets) != 0 {
		t.Fatalf("legacy partial was trusted: %v, reads %v", err, fixture.offsets)
	}
	if got, _ := os.ReadFile(dl.Path); !bytes.Equal(got, []byte("old")) {
		t.Fatalf("legacy partial modified: %q", got)
	}
	final := strings.TrimSuffix(dl.Path, ".part")
	if err := os.WriteFile(final, []byte("existing download"), 0o600); err != nil {
		t.Fatal(err)
	}
	verified, err := os.Lstat(dl.Path)
	if err != nil {
		t.Fatal(err)
	}
	if err := publishVaultFile(dl.Path, final, verified); !errors.Is(err, errVaultDestination) {
		t.Fatalf("an unrelated completed file was accepted: %v", err)
	}
	if got, _ := os.ReadFile(final); string(got) != "existing download" {
		t.Fatalf("existing output was changed: %q", got)
	}
	distinct := filepath.Join(dir, "paused.part")
	pausedID, err := st.EnqueueDownload(store.Download{MediaID: "channel:9:1", Path: distinct})
	if err != nil {
		t.Fatal(err)
	}
	dl = claimIntegrityJob(t, st)
	if dl.ID != pausedID {
		t.Fatal("wrong paused row")
	}
	if err := os.WriteFile(dl.Path, []byte("done"), 0o600); err != nil {
		t.Fatal(err)
	}
	verified, err = os.Lstat(dl.Path)
	if err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	q.runDownload(t.Context(), dl, func(_ context.Context, active store.Download, emit func(int64, int64)) (vaultDownloadResult, error) {
		if err := st.PauseDownload(active.ID); err != nil {
			t.Fatal(err)
		}
		emit(4, 4) // stale progress after the durable pause must not emit.
		return vaultDownloadResult{Bytes: 4, File: verified}, nil
	})
	paused, _, _ := st.GetDownload(pausedID)
	if paused.State != store.DownloadPaused {
		t.Fatalf("late success overwrote Pause: %+v", paused)
	}
	if _, err := os.Stat(strings.TrimSuffix(distinct, ".part")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("late success published a finished file: %v", err)
	}
	select {
	case event := <-events:
		t.Fatalf("the paused run published %#v", event)
	default:
	}
}

func TestVaultOnlyPublishesVerifiedBytesAndRecoversAnInterruptedPublish(t *testing.T) {
	for _, mode := range []string{"normal publish", "move before DB commit", "different final after move"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			st := openIntegrityStore(t, dir)
			m := &Manager{st: st, hub: NewHub()}
			q := &Queue{m: m}
			data := bytes.Repeat([]byte{51}, download.PartSize+3)
			dl := queuedIntegrityJob(t, st, dir, len(data))
			final := strings.TrimSuffix(dl.Path, ".part")
			fixture := &integrityMemorySource{memoryFile: memoryFile{data: data}}
			fetch := func(ctx context.Context, dl store.Download, progress func(int64, int64)) (vaultDownloadResult, error) {
				return downloadIntegrityFixture(m, ctx, dl, progress, fixture.builder)
			}
			if mode != "normal publish" {
				if _, err := fetch(t.Context(), dl, nil); err != nil {
					t.Fatal(err)
				}
				// A same-directory move stands in for Windows publication before
				// SQLite could commit Done. No tag, remote access, or live files.
				if err := os.Rename(dl.Path, final); err != nil {
					t.Fatal(err)
				}
				if mode == "different final after move" {
					if err := os.WriteFile(final, bytes.Repeat([]byte{88}, len(data)), 0o600); err != nil {
						t.Fatal(err)
					}
				}
				if _, err := st.RequeueRunning(); err != nil {
					t.Fatal(err)
				}
				dl = claimIntegrityJob(t, st)
				fixture = &integrityMemorySource{memoryFile: memoryFile{data: data}}
			}
			q.runDownload(t.Context(), dl, fetch)
			finished, ok, err := st.GetDownload(dl.ID)
			if !ok || err != nil {
				t.Fatalf("finished record: %v %v", ok, err)
			}
			got, err := os.ReadFile(final)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "different final after move" {
				if finished.State != store.DownloadFailed || finished.RetryAt != 0 || !bytes.Equal(got, bytes.Repeat([]byte{88}, len(data))) {
					t.Fatalf("mismatched output replaced or accepted: %+v", finished)
				}
			} else if finished.State != store.DownloadDone || finished.Offset != int64(len(data)) || !bytes.Equal(got, data) {
				t.Fatalf("verified final not published: %+v, bytes %d", finished, len(got))
			}
			if _, err := os.Lstat(dl.Path); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("publication left a separately writable partial: %v", err)
			}
			if mode != "normal publish" && len(fixture.offsets) != 0 {
				t.Fatalf("a complete or changed final should not fetch again: %v", fixture.offsets)
			}
		})
	}
}

func TestVaultDoesNotBorrowAnotherJobPartialForSamePath(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st, hub: NewHub()}
	data := []byte("first file")
	first := queuedIntegrityJob(t, st, dir, len(data))
	source := &integrityMemorySource{memoryFile: memoryFile{data: data}}
	if _, err := downloadIntegrityFixture(m, t.Context(), first, nil, source.builder); err != nil {
		t.Fatal(err)
	}
	if err := st.PauseDownload(first.ID); err != nil {
		t.Fatal(err)
	}
	id, err := st.EnqueueDownload(store.Download{MediaID: "different post", PeerKey: first.PeerKey,
		MsgID: first.MsgID, Size: first.Size, Path: first.Path})
	if err != nil {
		t.Fatal(err)
	}
	next := claimIntegrityJob(t, st)
	if next.ID != id || next.ID == first.ID {
		t.Fatal("not a different job on the same target path")
	}
	other := &integrityMemorySource{memoryFile: memoryFile{data: []byte("other data")}}
	if _, err := downloadIntegrityFixture(m, t.Context(), next, nil, other.builder); !errors.Is(err, errVaultPartial) || len(other.offsets) != 0 {
		t.Fatalf("different job used a known path without its own checkpoint: %v", err)
	}
	got, err := os.ReadFile(first.Path)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("the other job changed the first job's bytes: %v", err)
	}
}
