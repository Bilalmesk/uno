package tg

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
)

// newTestStream is a stream with no network behind it: every fetch it starts
// fails, which is what a test of the waiting and the marking needs.
func newTestStream(t *testing.T, size int64) *MediaStream {
	t.Helper()
	path := filepath.Join(t.TempDir(), "media.bin")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatalf("opening the test file: %v", err)
	}
	if err := file.Truncate(size); err != nil {
		t.Fatalf("sizing the test file: %v", err)
	}
	ctx, stop := context.WithCancel(context.Background())
	parts := int((size + streamPart - 1) / streamPart)
	s := &MediaStream{
		path: path, mime: "video/mp4", size: size,
		file: file, ctx: ctx, stop: stop,
		changed:  make(chan struct{}),
		have:     make([]bool, parts),
		inflight: make([]bool, parts),
		release:  func() {},
	}
	s.build = func(tg.InputFileLocationClass) (*downloader.Builder, error) {
		return nil, errors.New("this test has no network")
	}
	t.Cleanup(func() {
		stop()
		_ = file.Close()
	})
	return s
}

// A part is landed when its bytes are here. A write that is not a whole part is
// refused and nothing is counted, because the file is opened at its full length
// and a part marked on a short write is a video of zeros that plays.
func TestAShortWriteDoesNotLandAPart(t *testing.T) {
	s := newTestStream(t, 2*streamPart)
	w := &streamWriter{s: s}
	if _, err := w.WriteAt(make([]byte, streamPart-1), 0); !errors.Is(err, io.ErrShortWrite) {
		t.Fatalf("a short part gave %v, want a short write", err)
	}
	if got := s.Present(); got != 0 {
		t.Fatalf("%d bytes counted as here after a refused write, want 0", got)
	}
	// A whole part lands, and only that part.
	if _, err := w.WriteAt(make([]byte, streamPart), 0); err != nil {
		t.Fatalf("writing a whole part: %v", err)
	}
	if got := s.Present(); got != streamPart {
		t.Fatalf("%d bytes here, want one part", got)
	}
	if !partHere(s, 0) || partHere(s, streamPart) {
		t.Fatal("the wrong parts are marked as here")
	}
}

// A fetch that fails is not a verdict on the file: the bytes that are here stay
// readable, and a read that could not be answered can be asked again.
func TestAFailedFetchIsRetriedRatherThanKept(t *testing.T) {
	s := newTestStream(t, 2*streamPart)
	w := &streamWriter{s: s}
	body := make([]byte, streamPart)
	for i := range body {
		body[i] = byte(i % 251)
	}
	if _, err := w.WriteAt(body, 0); err != nil {
		t.Fatalf("writing the first part: %v", err)
	}
	// The second part is not here and every fetch fails, so this read ends with
	// an error rather than waiting for ever.
	short, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := s.ReadAt(short, make([]byte, 16), streamPart); err == nil {
		t.Fatal("a read of bytes no fetch could bring succeeded")
	}
	// The first part is still readable, and the stream is not poisoned: once
	// the bytes arrive, the same read answers them.
	got := make([]byte, 16)
	if n, err := s.ReadAt(short, got, 0); err != nil || n != 16 {
		t.Fatalf("reading the part that was already here gave %d, %v", n, err)
	}
	if _, err := w.WriteAt(body, streamPart); err != nil {
		t.Fatalf("writing the second part: %v", err)
	}
	if n, err := s.ReadAt(short, got, streamPart); err != nil || n != 16 {
		t.Fatalf("reading the part that arrived late gave %d, %v", n, err)
	}
}

// The handle is taken under the lock that closes it, so writers, readers and a
// close can run at once. This is the test that is run with -race.
func TestWritersReadersAndCloseRunTogether(t *testing.T) {
	const parts = 6
	s := newTestStream(t, parts*streamPart)
	body := make([]byte, streamPart)
	var wg sync.WaitGroup
	for i := 0; i < parts; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _ = (&streamWriter{s: s}).WriteAt(body, int64(i)*streamPart)
		}(i)
	}
	for i := 0; i < parts; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
			defer cancel()
			_, _ = s.ReadAt(ctx, make([]byte, 32), int64(i)*streamPart)
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		time.Sleep(20 * time.Millisecond)
		s.Close()
	}()
	wg.Wait()
}

// partHere reports whether one part is marked as here.
func partHere(s *MediaStream, off int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := int(off / streamPart)
	return i >= 0 && i < len(s.have) && s.have[i]
}
