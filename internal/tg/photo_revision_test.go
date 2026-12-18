package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func stagedPhoto(t *testing.T, mgr *Manager, peer string, photoID int64, edit int) store.Message {
	t.Helper()
	photo := testPhoto()
	photo.ID = photoID
	msg := &tg.Message{ID: 7, Date: 1700000000, EditDate: edit, Message: "Synthetic caption",
		Media: &tg.MessageMediaPhoto{Photo: photo}}
	m := mgr.messageForCache(peer, msg)
	if err := mgr.st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestEditedPhotoUsesCurrentBytesInBothVariants(t *testing.T) {
	const peer = "channel:5"
	const photoA = int64(9007199254740992)
	const photoB = photoA + 1 // The pair is identical if rounded through a JS Number.
	m, _ := mediaFileFixture(t, nil)
	a := stagedPhoto(t, m, peer, photoA, 0)
	calls := 0
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		calls++
		file := loc.(*tg.InputPhotoFileLocation)
		data := "first "
		if file.ID == photoB {
			data = "second "
		}
		return downloader.NewDownloader().Download(&memoryFile{data: []byte(data + file.ThumbSize)}, loc), nil
	}
	legacyPath := filepath.Join(m.dir, "legacy.jpg")
	if err := os.WriteFile(legacyPath, []byte("ambiguous data from upgrade"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetMediaPath(peer+":7:thumb", legacyPath, "image/jpeg", 12); err != nil {
		t.Fatal(err)
	}
	check := func(rev, want string, thumb bool, wantCalls int) string {
		t.Helper()
		path, mime, err := m.MediaFileRevision(t.Context(), peer, 7, thumb, rev)
		if err != nil || mime != "image/jpeg" || calls != wantCalls {
			t.Fatalf("download result path=%q mime=%q calls=%d/%d err=%v", path, mime, calls, wantCalls, err)
		}
		b, err := os.ReadFile(path)
		if err != nil || string(b) != want {
			t.Fatalf("download data=%q, want %q: %v", b, want, err)
		}
		return path
	}
	athumb := check(a.PhotoRevision, "first m", true, 1)
	afull := check(a.PhotoRevision, "first y", false, 2)
	b := stagedPhoto(t, m, peer, photoB, 1700000010)
	if a.PhotoRevision == "" || b.PhotoRevision == "" || a.PhotoRevision == b.PhotoRevision {
		t.Fatal("exact Telegram photo IDs must not alias")
	}
	before, _ := m.st.GetMessage(peer, 7)
	if before.PhotoRevision != b.PhotoRevision {
		t.Fatal("warm history and live event disagree about the current photo")
	}
	bthumb := check(b.PhotoRevision, "second m", true, 3)
	bfull := check(b.PhotoRevision, "second y", false, 4)
	if athumb == bthumb || afull == bfull || bthumb == bfull {
		t.Fatal("the separate photo variants share a file path")
	}
	check("", "second m", true, 4) // Existing revision-less native callers keep working.
	b.Text, b.EditTS = "Edited caption only", b.EditTS+1
	if err := m.st.UpsertMessage(b); err != nil {
		t.Fatal(err)
	}
	check(b.PhotoRevision, "second m", true, 4)
	if path, _, err := m.MediaFileRevision(t.Context(), peer, 7, true, a.PhotoRevision); path != "" || !errors.Is(err, errPhotoChanged) || calls != 4 {
		t.Fatalf("old renderer requested an old photo: path %q err %v calls %d", path, err, calls)
	}

	other, _ := mediaFileFixture(t, nil)
	other.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: []byte("different account")}, loc), nil
	}
	stagedPhoto(t, other, peer, photoB, int(b.EditTS))
	otherPath, _, err := other.MediaFileRevision(t.Context(), peer, 7, true, b.PhotoRevision)
	if err != nil || otherPath == bthumb {
		t.Fatalf("independent account cache path: %q (%v)", otherPath, err)
	}
	if data, err := os.ReadFile(otherPath); err != nil || string(data) != "different account" {
		t.Fatal("another profile did not get its own cache")
	}
	if err := m.st.ClearDialogHistory(peer); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{legacyPath, athumb, afull, bthumb, bfull} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("cache file survived this chat's clear: %q, err %v", path, err)
		}
	}
	if _, err := os.Stat(otherPath); err != nil {
		t.Fatal("clearing one store must not touch another", err)
	}
}

func TestLateEditedPhotoNeverPublishesItsRetiredRevision(t *testing.T) {
	const peer = "channel:5"
	m, _ := mediaFileFixture(t, nil)
	a := stagedPhoto(t, m, peer, 111, 1)
	start, proceed := make(chan struct{}), make(chan struct{})
	// Hold the old response without interrupting any newly requested photo.
	old := &heldPhoto{memoryFile: &memoryFile{data: []byte("first")}, start: start, proceed: proceed}
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		dl := downloader.NewDownloader()
		if loc.(*tg.InputPhotoFileLocation).ID == 111 {
			return dl.Download(old, loc), nil
		}
		return dl.Download(&memoryFile{data: []byte("second")}, loc), nil
	}
	done := make(chan error, 1)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() {
		_, _, err := m.MediaFileRevision(ctx, peer, 7, true, a.PhotoRevision)
		done <- err
	}()
	select {
	case <-start:
	case err := <-done:
		t.Fatalf("download did not reach the held response: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	b := stagedPhoto(t, m, peer, 112, 2)
	path, _, err := m.MediaFileRevision(ctx, peer, 7, true, b.PhotoRevision)
	if err != nil {
		t.Fatal(err)
	}
	close(proceed)
	if err := <-done; !errors.Is(err, errPhotoChanged) {
		t.Fatalf("late A did not recognize edit B: %v", err)
	}
	if _, ok := m.st.MediaPath(peer + ":7:thumb:" + a.PhotoRevision); ok {
		t.Fatal("A was recorded after B replaced it")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "second" {
		t.Fatalf("late A interfered with B: %q %v", data, err)
	}
	if files, err := filepath.Glob(filepath.Join(m.dir, "media", ".photo-*")); err != nil || len(files) != 0 {
		t.Fatalf("late A staging file not cleaned up: %v %v", files, err)
	}
}

type heldPhoto struct {
	*memoryFile
	start, proceed chan struct{}
}

func (f *heldPhoto) UploadGetFile(ctx context.Context, req *tg.UploadGetFileRequest) (tg.UploadFileClass, error) {
	if req.Offset == 0 {
		close(f.start)
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-f.proceed:
	}
	return f.memoryFile.UploadGetFile(ctx, req)
}

// A photo row whose media json yields no revision has to keep the key and the
// file it already has. Rejecting it at the key is what made such a photo stop
// rendering: the entry was on disk and the caller never saw it.
func TestPhotoWithoutRevisionKeepsItsCacheEntry(t *testing.T) {
	const peer = "channel:5"
	m, _ := mediaFileFixture(t, nil)
	// No ids at all, which is a photo Telegram named but did not send.
	if err := m.st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 7, SenderKey: peer,
		MediaKind: "photo", MediaJSON: `{"kind":"photo","thumb_type":"m"}`}); err != nil {
		t.Fatal(err)
	}
	cached := filepath.Join(m.dir, "photo-before-revisions.jpg")
	if err := os.WriteFile(cached, []byte("bytes cached before revisions"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetMediaPath(peer+":7:thumb", cached, "image/jpeg", 28); err != nil {
		t.Fatal(err)
	}
	calls := 0
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		calls++
		return downloader.NewDownloader().Download(&memoryFile{data: []byte("downloaded")}, loc), nil
	}
	path, mime, err := m.MediaFileRevision(t.Context(), peer, 7, true, "")
	if err != nil || path != cached || mime != "image/jpeg" || calls != 0 {
		t.Fatalf("revision-less photo: path %q want %q mime %q calls %d err %v", path, cached, mime, calls, err)
	}
	// With nothing cached it takes the path main takes: it reaches the download
	// stage and fails there for want of an id, rather than being refused at the
	// key before the file is even looked for.
	if _, _, err := m.MediaFileRevision(t.Context(), peer, 7, false, ""); err == nil || errors.Is(err, ErrNoMediaThumbnail) {
		t.Fatalf("revision-less photo with no cache entry: %v", err)
	}
}

// A peer key that could choose a directory is refused before a cache path is
// built from it, in both entry points.
func TestPeerKeyCannotChooseTheMediaDirectory(t *testing.T) {
	m, _ := mediaFileFixture(t, nil)
	for _, peer := range []string{"user:1/../../etc", "user/1", `user\1`, "user:1..2"} {
		if _, _, err := m.MediaFileRevision(t.Context(), peer, 7, true, ""); !errors.Is(err, errPeerKey) {
			t.Fatalf("peer key %q was accepted: %v", peer, err)
		}
	}
	mediaDir := filepath.Join(m.dir, "media")
	prior := store.Message{PeerKey: "user:1/../../etc", MsgID: 7}
	if err := m.writePhotoRevision(t.Context(), prior, nil, nil, mediaDir, filepath.Join(mediaDir, "escape.jpg")); !errors.Is(err, errPeerKey) {
		t.Fatalf("writePhotoRevision accepted an escaping key: %v", err)
	}
	// A clean key with a path that leaves the media directory is refused too.
	clean := store.Message{PeerKey: "user:1", MsgID: 7}
	if err := m.writePhotoRevision(t.Context(), clean, nil, nil, mediaDir, filepath.Join(m.dir, "outside.jpg")); !errors.Is(err, errPeerKey) {
		t.Fatalf("writePhotoRevision accepted a path outside the media directory: %v", err)
	}
}
