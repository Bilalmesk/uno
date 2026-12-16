package tg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/config"
	"uno/internal/store"
)

// expiringFile answers the first getFile with a dead file reference and the
// rest from memory, which is what Telegram does to a still whose reference has
// aged out: the first attempt is refused and the same document, fetched again
// with a fresh reference, works.
type expiringFile struct {
	*memoryFile
	expired error
	calls   int
}

func (f *expiringFile) UploadGetFile(ctx context.Context, req *tg.UploadGetFileRequest) (tg.UploadFileClass, error) {
	f.calls++
	if f.calls == 1 && f.expired != nil {
		return nil, f.expired
	}
	return f.memoryFile.UploadGetFile(ctx, req)
}

func mediaFileFixture(t *testing.T, still []byte) (*Manager, string) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	info := MediaInfo{Kind: "video", DocID: 456, AccessHash: 789, FileRef: "AQ==", ThumbType: "m",
		Size: int64(len(still)), Mime: "image/jpeg"}
	raw, err := json.Marshal(info)
	if err != nil {
		t.Fatalf("marshal media: %v", err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "user:1", MsgID: 7, SenderKey: "user:1",
		MediaKind: "video", MediaJSON: string(raw)}); err != nil {
		t.Fatalf("save message: %v", err)
	}
	m := New(dir, config.Config{}, st, nil)
	m.mu.Lock()
	m.self = &Self{ID: 9}
	m.state = StateReady
	m.mu.Unlock()
	return m, info.FileRef
}

// The thumbnail a user sees on a video card has to come back when its file
// reference has expired. This drives MediaFile itself, not the helper under it,
// so the cache bookkeeping and the recovery both have to work for the file to
// exist at the path MediaFile returns.
func TestMediaFileRecoversAnExpiredThumbnail(t *testing.T) {
	still := []byte("synthetic still bytes")
	m, _ := mediaFileFixture(t, still)
	file := &expiringFile{memoryFile: &memoryFile{data: still}, expired: tgerr.New(400, "FILE_REFERENCE_EXPIRED")}
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(file, loc), nil
	}
	m.refreshVideoPreview = func(ctx context.Context, cached store.Message, info MediaInfo) (MediaInfo, error) {
		fresh := info
		fresh.FileRef = "Ag=="
		return fresh, nil
	}

	path, mime, err := m.MediaFile(context.Background(), "user:1", 7, true)
	if err != nil {
		t.Fatalf("MediaFile: %v", err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read the thumbnail MediaFile returned: %v", err)
	}
	if !bytes.Equal(got, still) {
		t.Fatalf("the file at %s is %q, not the still the client served", path, got)
	}
	if file.calls < 2 {
		t.Fatalf("the download was attempted %d time(s); an expired reference must be retried once", file.calls)
	}
	if mime == "" {
		t.Fatal("MediaFile returned no mime type for the thumbnail")
	}
	if _, ok := m.st.MediaPath("user:1:7:thumb"); !ok {
		t.Fatal("the recovered thumbnail was not recorded in the media cache")
	}
}

// A still that cannot be recovered must fail the call and leave nothing behind,
// so the next request tries again instead of serving a truncated file.
func TestMediaFileLeavesNothingBehindWhenTheThumbnailCannotBeRecovered(t *testing.T) {
	still := []byte("synthetic still bytes")
	m, _ := mediaFileFixture(t, still)
	file := &expiringFile{memoryFile: &memoryFile{data: still}, expired: tgerr.New(400, "FILE_REFERENCE_EXPIRED")}
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(file, loc), nil
	}
	m.refreshVideoPreview = func(ctx context.Context, cached store.Message, info MediaInfo) (MediaInfo, error) {
		return MediaInfo{}, errors.New("the video is gone")
	}

	path, _, err := m.MediaFile(context.Background(), "user:1", 7, true)
	if err == nil {
		t.Fatalf("a thumbnail that cannot be recovered must fail, but MediaFile returned %q", path)
	}
	if path != "" {
		t.Fatalf("a failed thumbnail must return no path, got %q", path)
	}
	// The directory has to be empty, not merely free of the name we were
	// given: on failure that name is empty, so comparing against it can never
	// match and a test written that way proves nothing.
	entries, readErr := os.ReadDir(filepath.Join(m.dir, "media"))
	if readErr == nil && len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		t.Fatalf("a failed thumbnail left %v on disk", names)
	}
	if _, ok := m.st.MediaPath("user:1:7:thumb"); ok {
		t.Fatal("a failed thumbnail was recorded in the media cache")
	}
}
