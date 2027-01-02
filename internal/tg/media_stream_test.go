package tg

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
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
		waiting:  make([]int, parts),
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
// close can run at once. The writers and readers keep going while the close
// replaces the handle underneath them, which is the access the old code made
// without the lock: run with -race, this is the test that says so.
func TestWritersReadersAndCloseRunTogether(t *testing.T) {
	const parts = 4
	s := newTestStream(t, parts*streamPart)
	body := make([]byte, streamPart)
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < parts; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				_, _ = (&streamWriter{s: s}).WriteAt(body, int64(i)*streamPart)
			}
		}(i)
		go func(i int) {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
				_, _ = s.ReadAt(ctx, make([]byte, 32), int64(i)*streamPart)
				cancel()
			}
		}(i)
	}
	time.Sleep(20 * time.Millisecond)
	s.Close()
	time.Sleep(20 * time.Millisecond)
	close(stop)
	wg.Wait()
}

// A read the page cancelled stops at once and starts no fetch: the browser
// cancels a range request when the player closes, and a retry on behalf of
// nobody is a download spent on a video that is not on screen.
func TestACancelledReadStopsAtOnce(t *testing.T) {
	s := newTestStream(t, 2*streamPart)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	started := time.Now()
	if _, err := s.ReadAt(ctx, make([]byte, 8), 0); !errors.Is(err, context.Canceled) {
		t.Fatalf("a cancelled read gave %v, want the request's own error", err)
	}
	if took := time.Since(started); took > time.Second {
		t.Fatalf("a cancelled read took %v", took)
	}
	s.mu.Lock()
	inflight := 0
	for _, live := range s.inflight {
		if live {
			inflight++
		}
	}
	s.mu.Unlock()
	if inflight != 0 {
		t.Fatalf("%d fetches started for a reader that had gone", inflight)
	}
}

// partHere reports whether one part is marked as here.
func partHere(s *MediaStream, off int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := int(off / streamPart)
	return i >= 0 && i < len(s.have) && s.have[i]
}

// A fetch for a position nobody is waiting on is stopped, which is what a scrub
// leaves behind: the person dragged past that part, and fetching it is a
// download spent on a place on the timeline nobody is at.
func TestAFetchNobodyWaitsOnIsStopped(t *testing.T) {
	s := newTestStream(t, 4*streamPart)
	stopped := make(chan struct{})
	ctx, cancel := context.WithCancel(s.ctx)
	go func() {
		<-ctx.Done()
		close(stopped)
	}()
	s.mu.Lock()
	s.runs = append(s.runs, streamRun{from: 1, to: 2, cancel: cancel})
	s.inflight[1] = true
	// Nobody waits on part 1; somebody waits on part 3.
	s.waiting[3] = 1
	started := s.startFetchLocked(3, 3)
	s.mu.Unlock()
	if !started {
		t.Fatal("the fetch for the part that is being waited on was not started")
	}
	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Fatal("the fetch for a position nobody waited on kept running")
	}
	s.mu.Lock()
	stillFetching := s.inflight[1]
	s.mu.Unlock()
	if stillFetching {
		t.Fatal("the abandoned part is still marked as being fetched")
	}
}

// A fetch somebody is still waiting on is kept: two readers on two positions
// are not a reason to stop either of them.
func TestAFetchSomebodyWaitsOnIsKept(t *testing.T) {
	s := newTestStream(t, 4*streamPart)
	stopped := make(chan struct{})
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	go func() {
		<-ctx.Done()
		close(stopped)
	}()
	s.mu.Lock()
	s.runs = append(s.runs, streamRun{from: 1, to: 2, cancel: cancel})
	s.inflight[1] = true
	s.waiting[1] = 1
	s.waiting[3] = 1
	s.startFetchLocked(3, 3)
	s.mu.Unlock()
	select {
	case <-stopped:
		t.Fatal("a fetch somebody was waiting on was stopped")
	case <-time.After(200 * time.Millisecond):
	}
}

// A run that ends is matched by its own identity, not by its range: a new run
// for the same range may already have taken the parts, and a cleanup that
// matched by range would remove it and leave it unsweepable.
func TestACleanupDoesNotRemoveANewerRunForTheSameRange(t *testing.T) {
	s := newTestStream(t, 4*streamPart)
	s.mu.Lock()
	s.runs = []streamRun{{id: 1, from: 1, to: 2}, {id: 2, from: 1, to: 2}}
	s.inflight[1] = true
	s.finishRunLocked(1, streamPart, 2*streamPart)
	runs := len(s.runs)
	stillFetching := s.inflight[1]
	newest := s.runs[0].id
	s.mu.Unlock()
	if runs != 1 || newest != 2 {
		t.Fatalf("%d runs left, newest id %d: want the newer run kept", runs, newest)
	}
	if !stillFetching {
		t.Fatal("the newer run's part was freed by the older run's cleanup")
	}
}

// Three runs with one orphaned, and the survivor either side of it must both
// still be in the books, once each. The shape that fails is a leading orphan:
// the old sweep cancelled inside the walk that reuses the same array, and the
// books came out [3 3] - the middle run dropped and the last one listed twice.
// That run can then never be swept again, which is the thing this change is
// for. Reproduced outside the package before the fix.
func TestSweepingKeepsEveryRunThatSomebodyWaitsOn(t *testing.T) {
	for _, lead := range []bool{true, false} {
		name := "leading orphan"
		if !lead {
			name = "middle orphan"
		}
		t.Run(name, func(t *testing.T) {
			s := newTestStream(t, 6*streamPart)
			cancelled := make([]bool, 3)
			cancels := make([]context.CancelFunc, 3)
			for i := 0; i < 3; i++ {
				index := i
				ctx, cancel := context.WithCancel(s.ctx)
				cancels[i] = cancel
				go func() {
					<-ctx.Done()
					s.mu.Lock()
					cancelled[index] = true
					s.mu.Unlock()
				}()
			}
			defer func() {
				for _, cancel := range cancels {
					cancel()
				}
			}()
			runs := []streamRun{
				{id: 1, from: 0, to: 1, cancel: cancels[0]},
				{id: 2, from: 2, to: 3, cancel: cancels[1]},
				{id: 3, from: 4, to: 5, cancel: cancels[2]},
			}
			orphan := 0
			if !lead {
				orphan = 1
			}
			s.mu.Lock()
			s.runs = runs
			for i, run := range runs {
				if i == orphan {
					continue
				}
				s.waiting[run.from] = 1
			}
			s.sweepOrphansLocked()
			ids := make([]int, 0, len(s.runs))
			for _, run := range s.runs {
				ids = append(ids, run.id)
			}
			s.mu.Unlock()
			want := []int{2, 3}
			if lead {
				want = []int{2, 3}
			} else {
				want = []int{1, 3}
			}
			if len(ids) != len(want) || ids[0] != want[0] || ids[1] != want[1] {
				t.Fatalf("runs after the sweep are %v, want %v", ids, want)
			}
			deadline := time.Now().Add(2 * time.Second)
			for {
				s.mu.Lock()
				gone := cancelled[orphan]
				s.mu.Unlock()
				if gone {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the orphaned run was never cancelled")
				}
				time.Sleep(10 * time.Millisecond)
			}
		})
	}
}

// The wait a reader holds is released on every way out, including the one where
// the retry cap is reached. A waiter left behind is a part that looks watched
// for ever, and the fetch on it can never be swept - which is the defect this
// change exists to fix, arriving through the retry path.
func TestACappedRetryReleasesTheWait(t *testing.T) {
	s := newTestStream(t, 2*streamPart)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := s.ReadAt(ctx, make([]byte, 16), 0); err == nil {
		t.Fatal("a read of bytes no fetch could bring succeeded")
	}
	s.mu.Lock()
	waits := append([]int(nil), s.waiting...)
	s.mu.Unlock()
	for i, w := range waits {
		if w != 0 {
			t.Fatalf("part %d still has %d waiters after the reader gave up", i, w)
		}
	}
	// And the fetches that failed are out of the books, so nothing is left
	// looking in flight either.
	deadline := time.Now().Add(2 * time.Second)
	for {
		s.mu.Lock()
		runs := len(s.runs)
		s.mu.Unlock()
		if runs == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d runs still in the books after every fetch failed", runs)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestFinalStreamAttemptCompletesOrCancels(t *testing.T) {
	for _, mode := range []string{"bytes", "failure", "cancel"} {
		t.Run(mode, func(t *testing.T) {
			s := newTestStream(t, 2*streamPart)
			var attempts atomic.Int32
			third := make(chan struct{})
			releaseThird := make(chan struct{})
			thirdFinished := make(chan struct{})
			var once sync.Once
			release := func() { once.Do(func() { close(releaseThird) }) }
			defer release()
			body := bytes.Repeat([]byte{0x71}, int(streamPart))
			writeResult := make(chan error, 1)
			failed := errors.New("synthetic local failure")
			s.build = func(tg.InputFileLocationClass) (*downloader.Builder, error) {
				if attempts.Add(1) == 3 {
					close(third)
					defer close(thirdFinished)
					<-releaseThird
					if mode == "bytes" {
						_, err := (&streamWriter{s: s}).WriteAt(body, 0)
						writeResult <- err
					}
				}
				// The fake builder never creates a network downloader. In
				// bytes mode the actual writer has already landed the part.
				return nil, failed
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			type result struct {
				n   int
				err error
				got []byte
			}
			done := make(chan result, 1)
			go func() {
				got := make([]byte, 16)
				n, err := s.ReadAt(ctx, got, 0)
				done <- result{n, err, got}
			}()
			select {
			case <-third:
			case <-time.After(2 * time.Second):
				t.Fatal("last attempt did not start")
			}
			// Unrelated wakes must not drop the active reader's lease.
			for i := 0; i < 40; i++ {
				s.mu.Lock()
				wait := s.waiting[0]
				s.broadcastLocked()
				s.sweepOrphansLocked()
				runs := len(s.runs)
				s.mu.Unlock()
				if wait != 1 || runs != 1 {
					t.Fatalf("held last attempt lost ownership: wait=%d runs=%d", wait, runs)
				}
				time.Sleep(time.Millisecond)
			}
			select {
			case r := <-done:
				t.Fatalf("read ended before last attempt finished: %v", r.err)
			default:
			}
			if mode == "cancel" {
				cancel()
				select {
				case r := <-done:
					if !errors.Is(r.err, context.Canceled) {
						t.Fatalf("cancel result %v", r.err)
					}
				case <-time.After(time.Second):
					t.Fatal("cancel did not unblock read")
				}
				s.mu.Lock()
				wait := s.waiting[0]
				s.sweepOrphansLocked()
				runs := len(s.runs)
				s.mu.Unlock()
				if wait != 0 || runs != 0 {
					t.Fatalf("cancel retained wait=%d runs=%d", wait, runs)
				}
				release()
			} else {
				release()
				select {
				case r := <-done:
					if mode == "bytes" {
						if r.err != nil || r.n != 16 || !bytes.Equal(r.got, body[:16]) {
							t.Fatalf("landed bytes: n=%d err=%v got=%x", r.n, r.err, r.got)
						}
						if err := <-writeResult; err != nil {
							t.Fatal(err)
						}
					} else if r.err == nil {
						t.Fatal("all three failed unexpectedly succeeded")
					}
				case <-time.After(time.Second):
					t.Fatal("read did not finish")
				}
			}
			select {
			case <-thirdFinished:
			case <-time.After(time.Second):
				t.Fatal("held builder did not finish")
			}
			deadline := time.Now().Add(time.Second)
			for {
				s.mu.Lock()
				runs, wait := len(s.runs), s.waiting[0]
				s.mu.Unlock()
				if runs == 0 && wait == 0 {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("final wait=%d runs=%d", wait, runs)
				}
				time.Sleep(time.Millisecond)
			}
			if attempts.Load() != 3 {
				t.Fatalf("started %d attempts instead of three", attempts.Load())
			}
		})
	}
}

func TestFinalStreamAttemptWaitsForSharedLaterRange(t *testing.T) {
	s := newTestStream(t, 3*streamPart)
	first := bytes.Repeat([]byte{0x13}, int(streamPart))
	middle := bytes.Repeat([]byte{0x27}, int(streamPart))
	last := bytes.Repeat([]byte{0x39}, int(streamPart))
	if _, err := (&streamWriter{s: s}).WriteAt(middle, streamPart); err != nil {
		t.Fatal(err)
	}
	var attempts atomic.Int32
	otherStarted := make(chan struct{})
	otherRelease := make(chan struct{})
	finalStarted := make(chan struct{})
	finalRelease := make(chan struct{})
	var otherOnce, finalOnce sync.Once
	releaseOther := func() { otherOnce.Do(func() { close(otherRelease) }) }
	releaseFinal := func() { finalOnce.Do(func() { close(finalRelease) }) }
	defer releaseOther()
	defer releaseFinal()
	writes := make(chan error, 2)
	s.build = func(tg.InputFileLocationClass) (*downloader.Builder, error) {
		switch attempts.Add(1) {
		case 1:
			close(otherStarted)
			<-otherRelease
			_, err := (&streamWriter{s: s}).WriteAt(last, 2*streamPart)
			writes <- err
		case 4:
			close(finalStarted)
			<-finalRelease
			_, err := (&streamWriter{s: s}).WriteAt(first, 0)
			writes <- err
		}
		return nil, errors.New("synthetic local failure")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	other := make(chan error, 1)
	go func() {
		got := make([]byte, 16)
		n, err := s.ReadAt(ctx, got, 2*streamPart)
		if err == nil && (n != len(got) || !bytes.Equal(got, last[:16])) {
			err = errors.New("shared reader got wrong bytes")
		}
		other <- err
	}()
	select {
	case <-otherStarted:
	case <-time.After(time.Second):
		t.Fatal("shared reader did not start")
	}
	all := make(chan error, 1)
	go func() {
		got := make([]byte, 3*streamPart)
		n, err := s.ReadAt(ctx, got, 0)
		if err == nil && (n != len(got) || !bytes.Equal(got[:streamPart], first) ||
			!bytes.Equal(got[streamPart:2*streamPart], middle) || !bytes.Equal(got[2*streamPart:], last)) {
			err = errors.New("spanning reader got wrong bytes")
		}
		all <- err
	}()
	select {
	case <-finalStarted:
	case <-time.After(time.Second):
		t.Fatal("spanning reader did not start its third attempt")
	}
	releaseFinal()
	select {
	case err := <-writes:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("final writer did not finish")
	}
	select {
	case err := <-all:
		t.Fatalf("spanning reader returned before shared later range: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	releaseOther()
	for _, done := range []chan error{other, all} {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(time.Second):
			t.Fatal("reader did not complete")
		}
	}
	if err := <-writes; err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		s.mu.Lock()
		runs, waits := len(s.runs), s.waiting[0]+s.waiting[1]+s.waiting[2]
		s.mu.Unlock()
		if runs == 0 && waits == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("runs=%d waiting=%d after shared read", runs, waits)
		}
		time.Sleep(time.Millisecond)
	}
	if attempts.Load() != 4 {
		t.Fatalf("expected 1 shared and 3 spanning starts, got %d", attempts.Load())
	}
}

// newStreamForTest is a stream wired to a manager the way OpenStream wires one,
// with a fake range fetch in place of the network.
func newStreamForTest(t *testing.T, m *Manager, peer string, id int, play string, size int64, fetch func(ctx context.Context, begin, finish int64) error) *MediaStream {
	t.Helper()
	s := newTestStream(t, size)
	s.peer, s.id = peer, id
	s.cacheID = fmt.Sprintf("%s:%d:full", peer, id)
	s.takePlay(play)
	s.rangeFetch = fetch
	s.release = m.AcquireMedia()
	s.retire = func(x *MediaStream) { m.retireStream(s.cacheID, x) }
	if m.streams == nil {
		m.streams = map[string]*MediaStream{}
	}
	m.streams[s.cacheID] = s
	return s
}

// A player that closes stops the fetch, and the proof is the bytes rather than
// the call: they stop arriving and stay stopped, and the media lease is released
// so the cache can be cleared again.
func TestClosingThePlayerStopsTheFetch(t *testing.T) {
	const size = 64 * streamPart
	m := &Manager{}
	var s *MediaStream
	fetch := func(ctx context.Context, begin, finish int64) error {
		body := make([]byte, streamPart)
		for off := begin; off < finish; off += streamPart {
			if err := ctx.Err(); err != nil {
				return err
			}
			n := min(int64(streamPart), size-off)
			if _, err := (&streamWriter{s: s}).WriteAt(body[:n], off); err != nil {
				return err
			}
			time.Sleep(time.Millisecond)
		}
		return nil
	}
	s = newStreamForTest(t, m, "user:1", 7, "play-1", size, fetch)
	go s.run()
	deadline := time.Now().Add(5 * time.Second)
	for s.Present() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("no bytes arrived, so there was nothing to stop")
		}
		time.Sleep(2 * time.Millisecond)
	}
	present, stopped := m.PauseStream("user:1", 7, "play-1")
	if !stopped {
		t.Fatal("the pause answered that there was nothing to stop")
	}
	if present <= 0 || present >= size {
		t.Fatalf("the pause came at %d of %d bytes", present, size)
	}
	// This is the difference between a fetch that was stopped and a call that
	// was made: the byte count does not move again.
	time.Sleep(20 * time.Millisecond)
	at := s.Present()
	time.Sleep(150 * time.Millisecond)
	if got := s.Present(); got != at {
		t.Fatalf("%d bytes were here when the player closed and %d later: the fetch kept going", at, got)
	}
	// The lease is what a cache clear waits on, so a fetch that let go of it
	// leaves the person able to clear again.
	deadline = time.Now().Add(5 * time.Second)
	for {
		if m.mediaUse.TryLock() {
			m.mediaUse.Unlock()
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the media lease is still held after the player closed: clearing the cache would answer that the media is in use")
		}
		time.Sleep(2 * time.Millisecond)
	}
	// What landed is kept, so reopening the same video carries on from there.
	state := m.takePaused(s.cacheID, size, s.Path())
	if state == nil {
		t.Fatal("the pause kept nothing, so reopening starts from zero")
	}
	if state.present != present {
		t.Fatalf("the pause kept %d bytes, %d had landed", state.present, present)
	}
	// The pass fetches the last part first, so which parts are marked depends on
	// how far it got. What has to hold is that the marks and the byte count
	// agree: a marked part is a part a reopen will not fetch again.
	marked := 0
	for _, here := range state.have {
		if here {
			marked++
		}
	}
	if marked == 0 {
		t.Fatal("the pause kept no marked part, so a reopen would fetch every part again")
	}
	if int64(marked)*streamPart != state.present {
		t.Fatalf("%d parts are marked and %d bytes are counted, which cannot both be true", marked, state.present)
	}
}

// A close that arrives after the same video was reopened is a player that has
// already gone. It must not stop the fetch the new play is reading from: the
// reopened player would be handed a file that is closed under it, which is the
// kind of failure that gets reported as "sometimes it just will not play".
func TestALateCloseDoesNotStopTheNextPlay(t *testing.T) {
	const size = 64 * streamPart
	m := &Manager{}
	var s *MediaStream
	// The gate is BEFORE the write, so one admission is one published part. A
	// gate after the write marks the part and lets ensure return, and run can
	// then start another range while the first is still blocked - one token
	// would admit more than one part and this test would measure nothing.
	permit := make(chan struct{}, 1)
	waiting := make(chan struct{}, 64) // a range worker is blocked on the gate
	fetch := func(ctx context.Context, begin, finish int64) error {
		body := make([]byte, streamPart)
		for off := begin; off < finish; off += streamPart {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case waiting <- struct{}{}:
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-permit:
			}
			n := min(int64(streamPart), size-off)
			if _, err := (&streamWriter{s: s}).WriteAt(body[:n], off); err != nil {
				return err
			}
		}
		return nil
	}
	s = newStreamForTest(t, m, "user:1", 7, "play-1", size, fetch)
	done := make(chan struct{})
	go func() { defer close(done); s.run() }()
	t.Cleanup(s.Close)

	// The runner reaches the gate and waits there: nothing has been written yet.
	waitBlocked(t, waiting, 5*time.Second)
	if got := s.Present(); got != 0 {
		t.Fatalf("%d bytes were written before the first admission", got)
	}
	// One admission, one part.
	permit <- struct{}{}
	waitPresent(t, s, streamPart, 5*time.Second)
	// It is waiting again, so the runner did not exit after the first part.
	waitBlocked(t, waiting, 5*time.Second)

	// The same video is played again, which is what OpenStream does when it
	// finds a fetch already running: both plays now share the fetch.
	if !s.takePlay("play-2") {
		t.Fatal("the second player could not join the running fetch")
	}
	if _, stopped := m.PauseStream("user:1", 7, "play-1"); stopped {
		t.Fatal("a close for the play that had gone stopped the fetch of the play that had not")
	}
	// Exactly the one part that was admitted, and no more: a close for the old
	// play must not have published anything.
	if got := s.Present(); got != streamPart {
		t.Fatalf("%d bytes are here after a close for the old play; exactly one part was admitted", got)
	}

	// The next admission publishes exactly the next part, so the fetch is still
	// running and is still gated.
	permit <- struct{}{}
	waitPresent(t, s, 2*streamPart, 5*time.Second)
	if got := s.Present(); got != 2*streamPart {
		t.Fatalf("%d bytes are here after one more admission; exactly two were admitted", got)
	}

	// The play that is actually open stops it, and the runner exits rather than
	// being sampled: the close cancels the context, the fetch returns, and the
	// runner retires the fetch from the manager on its way out.
	if _, stopped := m.PauseStream("user:1", 7, "play-2"); !stopped {
		if m.streamFor("user:1:7:full") == nil {
			t.Fatal("the close for the open play was refused because the fetch was no longer in the manager")
		}
		t.Fatal("the close for the open play was refused while the fetch was still running")
	}
	if s.ctx.Err() == nil {
		t.Fatal("the last close did not cancel the range workers")
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the runner did not exit after the close")
	}
	// The runner's deferred function is what gives the media lease back. A
	// lease still held here means the fetch that the close ended is still
	// counted as in use, and the cache cannot be cleared until the process ends.
	if !m.mediaUse.TryLock() {
		t.Fatal("the runner exited without releasing the media lease")
	}
	m.mediaUse.Unlock()
	// Exactly the two admitted parts and no more. No permit is outstanding when
	// the close lands, so a range worker that has not passed the gate can only
	// take ctx.Done(), and nothing can publish a third part after the runner has
	// exited. This asserts the count itself instead of sampling it.
	if got := s.Present(); got != 2*streamPart {
		t.Fatalf("%d bytes are here after the runner exited; exactly two were admitted", got)
	}
}

// waitBlocked waits for a range worker to reach the gate.
func waitBlocked(t *testing.T, waiting chan struct{}, within time.Duration) {
	t.Helper()
	select {
	case <-waiting:
	case <-time.After(within):
		t.Fatal("no range worker reached the gate")
	}
}

func TestSharedStreamLimitsAbandonedPlayers(t *testing.T) {
	s := newTestStream(t, 2*streamPart)
	for i := 0; i < maxStreamPlays+1; i++ {
		if !s.takePlay(fmt.Sprint(i)) {
			t.Fatal("a live fetch should still serve a new player")
		}
	}
	if len(s.plays) != maxStreamPlays || !s.untracked {
		t.Fatal("the abandoned player limit did not hold")
	}
	for i := 0; i < maxStreamPlays; i++ {
		if _, stopped := s.pauseFor(fmt.Sprint(i)); stopped {
			t.Fatal("an untracked player still owns this fetch")
		}
	}
}

func TestNewestPlayerCanCloseFirst(t *testing.T) {
	m := &Manager{}
	s := putStream(t, m, "user:1", 7, 2*streamPart, "first")
	want := bytes.Repeat([]byte{0x43}, streamPart)
	if _, err := (&streamWriter{s: s}).WriteAt(want, 0); err != nil {
		t.Fatal(err)
	}
	for _, play := range []string{"second", "second", "third"} {
		if m.reuseStream(s.cacheID, play) != s {
			t.Fatalf("could not join %s", play)
		}
	}
	for _, play := range []string{"third", "second", "second", "unknown"} {
		if _, stopped := m.PauseStream(s.peer, s.id, play); stopped {
			t.Fatalf("close of %q interrupted the first reader", play)
		}
		got := make([]byte, len(want))
		if n, err := s.ReadAt(context.Background(), got, 0); err != nil || n != len(want) || !bytes.Equal(got, want) {
			t.Fatalf("first player lost its bytes after %q closed: %d %v", play, n, err)
		}
	}
	if present, stopped := m.PauseStream(s.peer, s.id, "first"); !stopped || present != streamPart {
		t.Fatalf("last close: stopped=%t present=%d", stopped, present)
	}
	if m.streamFor(s.cacheID) != nil || m.takePaused(s.cacheID, s.size, s.Path()) == nil {
		t.Fatal("last player did not leave a resumable file")
	}
}

func TestConcurrentPlayerClosesRetireOnce(t *testing.T) {
	m := &Manager{}
	s := putStream(t, m, "user:1", 7, 2*streamPart, "first")
	if !s.takePlay("second") {
		t.Fatal("second player could not join")
	}
	result := make(chan bool, 2)
	for _, token := range []string{"first", "second"} {
		go func() {
			_, stopped := m.PauseStream(s.peer, s.id, token)
			result <- stopped
		}()
	}
	if first, second := <-result, <-result; first == second {
		t.Fatalf("expected exactly one close to stop the fetch: %v %v", first, second)
	}
	if len(m.paused) != 0 {
		t.Fatal("zero downloaded bytes must not occupy a resume slot")
	}
}

func TestPausedMediaPrunesAndPreservesNewerState(t *testing.T) {
	m := &Manager{}
	now := time.Now()
	m.rememberPausedAt("expired", pausedMedia{at: now.Add(-2 * streamLifetime)}, now.Add(-2*streamLifetime))
	for i := 0; i < maxPausedMedia; i++ {
		m.rememberPausedAt(fmt.Sprint(i), pausedMedia{at: now.Add(time.Duration(i-maxPausedMedia) * time.Second)}, now)
	}
	if _, ok := m.paused["expired"]; ok || len(m.paused) != maxPausedMedia {
		t.Fatal("stale entry survived insertion or a fresh entry was lost")
	}
	m.rememberPausedAt("1", pausedMedia{at: now, present: 42}, now)
	m.rememberPausedAt("1", pausedMedia{at: now.Add(-time.Second), present: 7}, now)
	if m.paused["1"].present != 42 || len(m.paused) != maxPausedMedia {
		t.Fatal("a late close replaced newer progress or evicted an unrelated key")
	}
	m.rememberPausedAt("next", pausedMedia{at: now}, now)
	if _, ok := m.paused["0"]; ok || len(m.paused) != maxPausedMedia {
		t.Fatal("oldest record was not evicted at the limit")
	}
	m.rememberPausedAt("last", pausedMedia{at: now.Add(2 * streamLifetime)}, now.Add(2*streamLifetime))
	if len(m.paused) != 1 || m.paused["last"].at.IsZero() {
		t.Fatal("a later insert did not sweep the expired records")
	}
}

// The next play of a paused video uses what landed, once, and only while the
// file it names is still there: a part marked here that is not on disk is a
// video of zeros that plays.
func TestAReopenUsesWhatThePauseKept(t *testing.T) {
	m := &Manager{}
	s := newTestStream(t, 4*streamPart)
	path := s.Path()
	s.have[0], s.have[1], s.present = true, true, 2*streamPart
	kept := func() {
		// The record is tied to the file it was taken from, so the test takes it
		// from the file the same way a pause does.
		st, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat of the test file: %v", err)
		}
		m.paused = map[string]pausedMedia{
			s.cacheID: {have: append([]bool(nil), s.have...), present: s.present, size: s.size, mod: st.ModTime(), at: time.Now()},
		}
	}
	kept()
	have := make([]bool, len(s.have))
	if present := m.resumeParts(s.cacheID, s.size, path, have); present != 2*streamPart {
		t.Fatalf("the reopen answered %d bytes here, %d had landed", present, 2*streamPart)
	}
	if !have[0] || !have[1] || have[2] {
		t.Fatalf("the reopen carried %v, want the two parts that landed", have)
	}
	// Used once: a second open of the same file is a fetch from the beginning
	// rather than a promise about bytes nobody checked.
	if present := m.resumeParts(s.cacheID, s.size, path, make([]bool, len(s.have))); present != 0 {
		t.Fatalf("the same pause was used twice: %d bytes", present)
	}
	// A record whose file has gone is dropped rather than trusted.
	kept()
	gone := filepath.Join(t.TempDir(), "not-there.bin")
	if present := m.resumeParts(s.cacheID, s.size, gone, make([]bool, len(s.have))); present != 0 {
		t.Fatalf("a pause whose file is gone was trusted: %d bytes", present)
	}
}

func TestPausedMediaWorkingSet(t *testing.T) {
	m := &Manager{}
	now := time.Now()
	m.rememberPaused("expired", pausedMedia{at: now.Add(-streamLifetime - time.Minute)})
	for i := 0; i < maxPausedMedia; i++ {
		m.rememberPaused(fmt.Sprint(i), pausedMedia{at: now.Add(time.Duration(i-maxPausedMedia) * time.Second)})
		if _, ok := m.paused["expired"]; ok {
			t.Fatal("expired bitmap still retained")
		}
	}
	m.rememberPaused("0", pausedMedia{at: now, present: 9})
	if len(m.paused) != maxPausedMedia {
		t.Fatal("replacement evicted another download")
	}
	m.rememberPaused("next", pausedMedia{at: now})
	if _, ok := m.paused["1"]; ok || len(m.paused) != maxPausedMedia || m.paused["0"].present != 9 {
		t.Fatal("expected oldest bitmap evicted and refreshed entry retained")
	}
}

func TestNewestPlayerCanCloseBeforeOlderPlayer(t *testing.T) {
	m := &Manager{}
	s := newStreamForTest(t, m, "user:1", 7, "first", 2*streamPart, nil)
	defer s.release()
	if m.reuseStream(s.cacheID, "second") != s {
		t.Fatal("second play did not join")
	}
	body := []byte("still playing")
	if _, err := (&streamWriter{s: s}).WriteAt(append(body, make([]byte, streamPart-len(body))...), 0); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{"second", "second", "unknown"} {
		if _, stopped := m.PauseStream("user:1", 7, token); stopped {
			t.Fatalf("%q stopped another player", token)
		}
	}
	buf := make([]byte, len(body))
	if _, err := s.ReadAt(context.Background(), buf, 0); err != nil || !bytes.Equal(buf, body) {
		t.Fatalf("first player lost its data: %q, %v", buf, err)
	}
	if _, stopped := m.PauseStream("user:1", 7, "first"); !stopped {
		t.Fatal("last play did not stop the fetch")
	}
}
