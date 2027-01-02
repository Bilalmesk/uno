package tg

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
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
	s.takePlay(play)
	return s
}

// liveOrRefused is the outcome the player needs: a live fetch, a finished
// readable replacement, or a stated refusal. Completion can retire a fresh
// fetch before the caller can check the map, so map absence alone is not a
// failed reopen. The race tests separately reject their exact retired pointer.
func liveOrRefused(t *testing.T, m *Manager, got *MediaStream, err error, cacheID string, body []byte) {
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
	// A retired replacement can outlive its manager entry. Close the
	// caller's handle and require run to release its media lease after
	// saving the cache path, before the fixture closes SQLite.
	t.Cleanup(func() {
		got.Close()
		deadline := time.Now().Add(5 * time.Second)
		for !m.mediaUse.TryLock() {
			if time.Now().After(deadline) {
				t.Fatal("the stream retained its media lease after close")
			}
			time.Sleep(2 * time.Millisecond)
		}
		m.mediaUse.Unlock()
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if live := m.streamFor(cacheID); got != live {
		// A successful fresh fetch can finish and retire before this assertion.
		// Do not excuse a dead/partial fetch or a different live map winner:
		// require a finished, non-closed handle and independently read the
		// entire expected file, not just the part a retired fetch may have.
		got.mu.Lock()
		finished := got.wholeFile && got.retired && !got.closed && got.present == got.size
		got.mu.Unlock()
		if live != nil || !finished || got.cacheID != cacheID || int64(len(body)) != got.Size() {
			t.Fatal("the reopen answered neither the live fetch nor a complete replacement")
		}
		p := make([]byte, len(body))
		n, readErr := got.ReadAt(ctx, p, 0)
		if readErr != nil || n != len(body) || !bytes.Equal(p, body) {
			t.Fatalf("the completed replacement is not fully readable: n=%d err=%v", n, readErr)
		}
		return
	}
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

// A fast successful fetch can finish before the player checks its handle.
// Force that ordering rather than depending on which goroutine wins a race.
func TestACompletedOpenRemainsReadableAfterRetirement(t *testing.T) {
	body := append(bytes.Repeat([]byte{0x71}, int(streamPart)), bytes.Repeat([]byte{0x72}, int(streamPart))...)
	m, _ := mediaFileFixture(t, body)
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: body}, loc), nil
	}

	got, err := m.OpenStream("user:1", 7, "play-B")
	if err != nil || got == nil {
		t.Fatalf("opening a fresh fetch: stream=%v err=%v", got != nil, err)
	}
	t.Cleanup(got.Close)
	deadline := time.Now().Add(5 * time.Second)
	for m.streamFor(got.cacheID) != nil {
		if time.Now().After(deadline) {
			t.Fatal("the fresh fetch did not retire after completion")
		}
		time.Sleep(2 * time.Millisecond)
	}
	if !got.Complete() {
		t.Fatal("the fresh fetch did not complete")
	}
	liveOrRefused(t, m, got, nil, got.cacheID, body)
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
	m.testHookStream = func(stage string, s *MediaStream) {
		switch stage {
		case "reuse":
			reached <- s
			<-resume
		case "retire":
			// Only the fetch under test is held. Any other retirement in this
			// test - the fetch an open builds and closes when it loses, for one -
			// has to go through, or the test deadlocks on its own scaffolding.
			if s == old {
				retiring <- s
				<-letRetire
			}
		}
	}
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
	liveOrRefused(t, m, got.s, got.err, old.cacheID, fetched)
}

// The same window on the other path: an open that finds nothing running creates
// a fetch, and recording it is a second place where a fetch that has been
// retired can still be in the manager. A play must not be attached to it.
func TestAnOpenNeverAttachesAPlayToAFetchThatDied(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: bytes.Repeat([]byte{0x51}, int(size))}, loc), nil
	}
	// The fetch that will be retired, built before any goroutine exists so the
	// hook below can compare against it without a race. It is taken out of the
	// manager first, so the open below finds nothing and takes the insert path,
	// and put back while that open is held at the record.
	dead := putStream(t, m, "user:1", 7, size, "play-A")
	m.streamMu.Lock()
	delete(m.streams, dead.cacheID)
	m.streamMu.Unlock()

	beforeKeep := make(chan struct{}, 1)
	letKeep := make(chan struct{})
	retiring := make(chan *MediaStream, 1)
	letRetire := make(chan struct{})
	m.testHookStream = func(stage string, s *MediaStream) {
		switch stage {
		case "insert":
			beforeKeep <- struct{}{}
			<-letKeep
		case "retire":
			// Only this fetch is held. The fetch the open built is closed too
			// when it loses, and holding that one would deadlock the test on its
			// own scaffolding rather than on the code.
			if s == dead {
				retiring <- s
				<-letRetire
			}
		}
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
	case <-beforeKeep:
	case <-time.After(5 * time.Second):
		close(letKeep)
		t.Fatal("the open never reached the record of its own fetch")
	}

	// Recorded now, so the open's own fetch is the loser, and then retired: the
	// state is set first and the drop from the manager comes second, which is
	// the gap.
	m.streamMu.Lock()
	m.streams[dead.cacheID] = dead
	m.streamMu.Unlock()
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
	liveOrRefused(t, m, got.s, got.err, dead.cacheID, bytes.Repeat([]byte{0x51}, int(size)))
}

// A fetch that loses the race to be recorded must give back the media lease it
// took when it was built. Its only release is run's deferred call, and run never
// starts for a fetch that lost, so without an explicit release the lease is held
// until the process ends and clearing the cache answers "cached media is in use"
// for the rest of the session. That is the line this test exists to make
// necessary: take it out and this fails.
func TestAFetchThatLosesTheRaceGivesItsLeaseBack(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	if err := os.MkdirAll(filepath.Join(m.dir, "media"), 0o700); err != nil {
		t.Fatalf("making the media directory: %v", err)
	}
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(&memoryFile{data: bytes.Repeat([]byte{0x61}, int(size))}, loc), nil
	}
	// The manager starts empty, so the open below builds a fetch of its own and
	// goes to record it.
	beforeKeep := make(chan struct{}, 1)
	letKeep := make(chan struct{})
	m.testHookStream = func(stage string, s *MediaStream) {
		if stage == "insert" {
			beforeKeep <- struct{}{}
			<-letKeep
		}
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
	case <-beforeKeep:
	case <-time.After(5 * time.Second):
		close(letKeep)
		t.Fatal("the open never reached the record of its own fetch")
	}

	// A live fetch for the same media is recorded first, so the open above loses
	// the race. It carries no lease of its own: this fixture's streams do not
	// take one, so the only lease in play is the loser's.
	winner := putStream(t, m, "user:1", 7, size, "play-A")
	want := bytes.Repeat([]byte{0x61}, int(streamPart))
	if _, err := (&streamWriter{s: winner}).WriteAt(want, 0); err != nil {
		close(letKeep)
		t.Fatalf("writing the winner's bytes: %v", err)
	}
	close(letKeep)

	var got answer
	select {
	case got = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the open did not resolve")
	}
	if got.err != nil {
		t.Fatalf("the open refused: %v", got.err)
	}
	if got.s != winner {
		t.Fatal("the open did not answer the live fetch it lost the race to")
	}
	liveOrRefused(t, m, got.s, got.err, winner.cacheID, want)

	// The winner must have adopted the play that asked for it. Without this the
	// test passes on a keepStream that returns the live stream without taking
	// the new play, and in production the second player's close is refused
	// because the stream still answers to the play before it. Asked through the
	// path a real close takes rather than by reading the field.
	if _, stopped := m.PauseStream("user:1", 7, "play-A"); stopped {
		t.Fatal("the winner still answers the play it had before the open: the new play was never adopted")
	}
	again := make([]byte, 8)
	if n, err := winner.ReadAt(context.Background(), again, 0); err != nil || n != len(again) {
		t.Fatalf("the winner stopped being readable after a close for the old play: n=%d err=%v", n, err)
	}

	// The user-visible half: with the loser's lease given back, the cache can be
	// cleared. Held, it answers "cached media is in use" until the process ends.
	if _, err := m.ClearCachedMedia(); err != nil {
		t.Fatalf("clearing the cache after the losing fetch finished: %v", err)
	}
}
