package tg

import (
	"bytes"
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
)

// putStream registers a stream for one media in the manager the way a running
// fetch is found by the next open, and gives it a play token so a close can
// name it.
func putStream(t *testing.T, m *Manager, peer string, id int, size int64, play string) *MediaStream {
	t.Helper()
	s := newTestStream(t, size)
	s.peer, s.id = peer, id
	s.cacheID = fmt.Sprintf("%s:%d:full", peer, id)
	s.release = func() {}
	s.retire = func(x *MediaStream) { m.retireStream(s.cacheID, x) }
	if m.streams == nil {
		m.streams = map[string]*MediaStream{}
	}
	m.streams[s.cacheID] = s
	s.usePlay(play)
	return s
}

// liveOrRefused is the assertion both of these tests end on, and it is the one
// a person needs: the reopen either plays the video or says it will not. A
// stream that is not the live one, and not a stated refusal, is neither.
func liveOrRefused(t *testing.T, m *Manager, got *MediaStream, err error, cacheID string, want *MediaStream, body []byte) {
	t.Helper()
	if err != nil {
		if err.Error() == "" {
			t.Fatal("the reopen refused with an empty error")
		}
		t.Logf("the reopen refused: %v", err)
		return
	}
	if got == nil {
		t.Fatal("the reopen answered no stream and no error")
	}
	if live := m.streamFor(cacheID); got != live {
		t.Fatalf("the reopen answered a stream the manager does not hold: it is neither the live fetch nor a refusal")
	}
	if want != nil && got != want {
		t.Fatalf("the reopen answered a different stream than the live one the manager holds")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	p := make([]byte, 8)
	n, readErr := got.ReadAt(ctx, p, 0)
	if n == 0 && readErr == nil {
		t.Fatal("the reopen answered zero bytes and no error: a player gets a video that is there and empty, with nothing to report")
	}
	if readErr != nil {
		t.Fatalf("the live stream the reopen answered could not be read: n=%d err=%v", n, readErr)
	}
	if len(body) >= n && !bytes.Equal(p[:n], body[:n]) {
		t.Fatalf("the live stream the reopen answered handed back bytes that are not the file's: %x", p[:n])
	}
}

// A reopen that finds a fetch in the manager and then loses the race to that
// fetch's own retirement must not hand it back as a successful reopen. The
// caller would get a handle and no error, and every read of it answers nothing:
// a player that opens a video, is told it opened, and shows an empty frame with
// nothing to report.
func TestAReopenNeverHandsBackTheStreamItRetired(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	old := putStream(t, m, "user:1", 7, size, "play-A")
	body := bytes.Repeat([]byte{0x41}, int(streamPart))
	if _, err := (&streamWriter{s: old}).WriteAt(body, 0); err != nil {
		t.Fatalf("writing the part that had landed: %v", err)
	}

	reached := make(chan *MediaStream, 1)
	resume := make(chan struct{})
	retiring := make(chan *MediaStream, 1)
	letRetire := make(chan struct{})
	testHookStream = func(stage string, s *MediaStream) {
		switch stage {
		case "reuse":
			reached <- s
			<-resume
		case "retire":
			retiring <- s
			<-letRetire
		}
	}
	defer func() { testHookStream = nil }()
	// A reopen that falls through starts its own fetch; this is what it fetches.
	// The same bytes the first fetch wrote, so a read that lands on either is
	// the file's own and not a difference in what was served.
	fetched := bytes.Repeat([]byte{0x41}, int(size))
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: fetched}, loc), nil
	}

	type answer struct {
		s   *MediaStream
		err error
	}
	done := make(chan answer, 1)
	go func() {
		s, err := m.OpenStream("user:1", 7, "play-B")
		done <- answer{s, err}
	}()

	select {
	case got := <-reached:
		if got != old {
			close(resume)
			t.Fatal("the reopen's lookup did not capture the running fetch")
		}
	case <-time.After(5 * time.Second):
		close(resume)
		t.Fatal("the reopen never reached the reuse it was meant to race")
	}

	// The player that owned the fetch closes while the reopen holds it. The
	// close sets the stream's state first and drops it from the manager second,
	// and this holds that second step: the fetch is retired and still in the
	// manager, which is exactly the state the reopen must not resume with.
	closed := make(chan struct{})
	go func() { old.Close(); close(closed) }()
	select {
	case got := <-retiring:
		if got != old {
			close(resume)
			close(letRetire)
			t.Fatal("the retirement that was held was not the fetch that was closed")
		}
	case <-time.After(5 * time.Second):
		close(resume)
		t.Fatal("the retirement never reached the drop it was meant to race")
	}
	close(resume)

	var got answer
	select {
	case got = <-done:
	case <-time.After(5 * time.Second):
		close(letRetire)
		t.Fatal("the reopen did not resolve")
	}
	close(letRetire)
	<-closed

	if got.err == nil && got.s == old {
		b := make([]byte, 8)
		n, readErr := got.s.ReadAt(context.Background(), b, 0)
		t.Fatalf("the reopen answered the stream it had already retired: read n=%d err=%v", n, readErr)
	}
	liveOrRefused(t, m, got.s, got.err, old.cacheID, nil, body)
}

// The same window on the other path: an open that finds nothing running creates
// a fetch, and the record of it is a second place where a fetch that has been
// retired can still be in the manager. A play must not be attached to it.
func TestAnOpenNeverAttachesAPlayToAFetchThatDied(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: bytes.Repeat([]byte{0x51}, int(size))}, loc), nil
	}
	// The map starts empty, so the open below takes the insert path.
	beforeKeep := make(chan struct{}, 1)
	letKeep := make(chan struct{})
	retiring := make(chan *MediaStream, 1)
	letRetire := make(chan struct{})
	testHookStream = func(stage string, s *MediaStream) {
		switch stage {
		case "insert":
			beforeKeep <- struct{}{}
			<-letKeep
		case "retire":
			retiring <- s
			<-letRetire
		}
	}
	defer func() { testHookStream = nil }()

	type answer struct {
		s   *MediaStream
		err error
	}
	done := make(chan answer, 1)
	go func() {
		s, err := m.OpenStream("user:1", 7, "play-B")
		done <- answer{s, err}
	}()
	select {
	case <-beforeKeep:
	case <-time.After(5 * time.Second):
		close(letKeep)
		t.Fatal("the open never reached the record of its own fetch")
	}

	// A fetch for the same media is recorded and then retired: the flag is set
	// first and the drop from the manager comes second, which is the gap.
	dead := putStream(t, m, "user:1", 7, size, "play-A")
	closed := make(chan struct{})
	go func() { dead.Close(); close(closed) }()
	select {
	case got := <-retiring:
		if got != dead {
			close(letKeep)
			close(letRetire)
			t.Fatal("the retirement that was held was not the fetch that was closed")
		}
	case <-time.After(5 * time.Second):
		close(letKeep)
		t.Fatal("the retirement never reached the drop it was meant to race")
	}

	close(letKeep)
	var got answer
	select {
	case got = <-done:
	case <-time.After(5 * time.Second):
		close(letRetire)
		t.Fatal("the open did not resolve")
	}
	close(letRetire)
	<-closed

	if got.err == nil && got.s == dead {
		t.Fatal("the open attached its play to a fetch that had been retired")
	}
	liveOrRefused(t, m, got.s, got.err, dead.cacheID, nil, bytes.Repeat([]byte{0x51}, int(size)))
}
