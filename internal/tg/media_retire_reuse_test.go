package tg

import (
	"bytes"
	"context"
	"fmt"
	"testing"
	"time"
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

// A reopen that finds a stream in the manager and then loses the race to that
// stream's own retirement must not hand the retired stream back as a successful
// reopen. The caller gets a handle and no error, and every read of it answers
// nothing: a player that opens a video, is told it opened, and shows an empty
// frame with nothing to report.
//
// The sequence is the one the hold recorded: a reopen looks up the running
// fetch, the player that owned it closes while the reopen is holding it, a live
// fetch for the same media takes its place, and the reopen then finishes.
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
	testHookStreamReuse = func(s *MediaStream) { reached <- s; <-resume }
	defer func() { testHookStreamReuse = nil }()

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

	// The player that owned the fetch closes while the reopen holds it.
	if _, stopped := m.PauseStream("user:1", 7, "play-A"); !stopped {
		close(resume)
		t.Fatal("closing the player did not stop its fetch")
	}
	// A live fetch for the same media takes its place, with its own bytes, so a
	// reopen that resumes with the pointer it captured cannot be mistaken for
	// one that found this.
	fresh := putStream(t, m, "user:1", 7, size, "play-C")
	want := bytes.Repeat([]byte{0x43}, int(streamPart))
	if _, err := (&streamWriter{s: fresh}).WriteAt(want, 0); err != nil {
		close(resume)
		t.Fatalf("writing the replacement: %v", err)
	}
	close(resume)

	var got answer
	select {
	case got = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the reopen did not resolve")
	}

	p := make([]byte, 8)
	if n, err := fresh.ReadAt(context.Background(), p, 0); err != nil || n != len(p) || !bytes.Equal(p, want[:8]) || m.streamFor(old.cacheID) != fresh {
		t.Fatalf("the replacement is no longer what the manager holds: bytes=%x n=%d err=%v", p, n, err)
	}
	if got.err == nil && got.s == old {
		b := make([]byte, 8)
		n, readErr := got.s.ReadAt(context.Background(), b, 0)
		t.Fatalf("the reopen answered the stream it had already retired: read n=%d err=%v", n, readErr)
	}
	if got.err == nil && got.s == nil {
		t.Fatal("the reopen answered no stream and no error")
	}
}
