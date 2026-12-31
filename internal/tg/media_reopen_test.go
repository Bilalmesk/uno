package tg

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// gatedFile serves the first part of a file and holds everything after it until
// the test lets it through, so a fetch can be caught mid-flight instead of
// racing a fetch that finishes before anything is asked of it. A fetch that is
// retired while it waits sees its own context end, the way a real one does.
type gatedFile struct {
	*memoryFile
	allow chan struct{}
	once  sync.Once
}

func (f *gatedFile) UploadGetFile(ctx context.Context, req *tg.UploadGetFileRequest) (tg.UploadFileClass, error) {
	// A stream asks for the last part first and then walks from the beginning,
	// so a gate that held everything past the first part would hold the very
	// first request and the fetch would never start at all. The first and last
	// parts are served; everything between them waits for the test.
	last := int64(len(f.memoryFile.data)/streamPart-1) * streamPart
	if req.Offset != 0 && req.Offset != last {
		select {
		case <-f.allow:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return f.memoryFile.UploadGetFile(ctx, req)
}

func (f *gatedFile) release() { f.once.Do(func() { close(f.allow) }) }

// addMedia gives the fixture's manager another video in the same peer, so a
// test can have more than one stream for one chat.
func addMedia(t *testing.T, m *Manager, id int, size int64) {
	t.Helper()
	raw, err := json.Marshal(MediaInfo{Kind: "video", DocID: int64(900 + id), AccessHash: 789,
		FileRef: "AQ==", ThumbType: "m", Size: size, Mime: "video/mp4"})
	if err != nil {
		t.Fatalf("marshal media %d: %v", id, err)
	}
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:1", MsgID: id, SenderKey: "user:1",
		MediaKind: "video", MediaJSON: string(raw)}); err != nil {
		t.Fatalf("save message %d: %v", id, err)
	}
}

// A stream that has been retired and is then reopened must do one of two
// things: refetch and hand back real bytes, or refuse with an error that says
// why. What it must never do is answer a stream that yields zero bytes and no
// error, because a player that gets that shows a video that is there and empty
// and has nothing to report. That silence is what the hold on this branch
// recorded, so the test asks the question the hold asks rather than assuming
// which of the two answers is right.
//
// Two more streams for the same peer sit in the same test: B is open while A is
// retired, so the retirement is not the only thing happening, and C is opened
// fresh afterwards and has to be readable, so the two outcomes can be compared
// rather than one of them being the only evidence.
func TestAReopenAfterARetirementRefetchesOrSaysWhy(t *testing.T) {
	const size = 8 * streamPart
	body := bytes.Repeat([]byte{0x5a}, size)
	m, _ := mediaFileFixture(t, body)
	addMedia(t, m, 8, size)
	addMedia(t, m, 9, size)
	file := &gatedFile{memoryFile: &memoryFile{data: body}, allow: make(chan struct{})}
	t.Cleanup(file.release)
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(file, loc), nil
	}

	a, err := m.OpenStream("user:1", 7, "play-a")
	if err != nil {
		t.Fatalf("opening the first stream: %v", err)
	}
	waitPresent(t, a, 1, 5*time.Second)

	// A second stream for the same peer, open while A is retired below.
	b, err := m.OpenStream("user:1", 8, "play-b")
	if err != nil {
		t.Fatalf("opening the second stream for the same peer: %v", err)
	}
	if b == nil {
		t.Fatal("the second stream for the same peer came back nil with no error")
	}

	// The real path a player takes: it closes, and the fetch for that play is
	// stopped. Not a field poked to look retired.
	kept, stopped := m.PauseStream("user:1", 7, "play-a")
	if !stopped {
		t.Fatalf("closing the player did not stop its fetch, %d bytes had landed", kept)
	}
	if live := m.streamFor("user:1:7:full"); live != nil {
		t.Fatal("the stopped fetch is still the manager's stream for that media")
	}

	// The reopen, which is the question.
	again, reopenErr := m.OpenStream("user:1", 7, "play-a2")
	switch {
	case reopenErr != nil:
		if reopenErr.Error() == "" {
			t.Fatal("the reopen refused with an empty error")
		}
		t.Logf("the reopen refused: %v", reopenErr)
	case again == nil:
		t.Fatal("the reopen answered no stream and no error")
	default:
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		// One part, which is the part that had landed before the stop: the
		// fetch behind it is gated, so asking for more would wait on a fetch
		// the test has not let through yet and measure the gate, not the reopen.
		buf := make([]byte, int(streamPart))
		n, readErr := again.ReadAt(ctx, buf, 0)
		cancel()
		if n == 0 && readErr == nil {
			t.Fatal("the reopen answered zero bytes and no error: a player gets a video that is there and empty, with nothing to report")
		}
		if n == 0 {
			t.Fatalf("the reopen answered no bytes and %v", readErr)
		}
		if readErr != nil {
			t.Fatalf("the reopen answered %d bytes and %v", n, readErr)
		}
		if !bytes.Equal(buf[:n], body[:n]) {
			t.Fatalf("the reopen answered %d bytes that are not the file's", n)
		}
		t.Logf("the reopen refetched: %d bytes here, %d landed before the stop", again.Present(), kept)
	}

	// A fresh stream for the same peer, readable in the same test, so the
	// reopen's outcome is not the only thing that was measured.
	c, err := m.OpenStream("user:1", 9, "play-c")
	if err != nil {
		t.Fatalf("opening the fresh stream: %v", err)
	}
	file.release()
	waitPresent(t, c, size, 10*time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	got := make([]byte, size)
	if _, err := c.ReadAt(ctx, got, 0); err != nil {
		t.Fatalf("reading the fresh stream: %v", err)
	}
	if !bytes.Equal(got, body) {
		t.Fatal("the fresh stream for the same peer did not hand back the file's bytes")
	}
}

// waitPresent waits until the stream holds at least want bytes, and fails with
// what it did hold rather than hanging when it never gets there.
func waitPresent(t *testing.T, s *MediaStream, want int64, within time.Duration) {
	t.Helper()
	deadline := time.Now().Add(within)
	for s.Present() < want {
		if time.Now().After(deadline) {
			t.Fatalf("%d of %d bytes arrived within %s", s.Present(), want, within)
		}
		time.Sleep(2 * time.Millisecond)
	}
}
