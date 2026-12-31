package tg

// MediaFile answers once an attachment is whole on disk. That is the right
// moment for a picture and the wrong one for a video: the player is given no
// address until the last byte has arrived, so a two-minute clip means two
// minutes of nothing.
//
// MediaStream is the same fetch answered at once: the file's shape now, its
// bytes as they land, and a wait for any byte a reader asks for that has not
// landed yet. The last part is fetched first, because an mp4 can keep its index
// at the end of the file and a player that has the index can start.

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/download"
)

// streamPart is the unit a fetch is asked for in. It is Telegram's own part
// size, because a range that starts anywhere else is refused by the protocol.
const streamPart = download.PartSize

// streamCeiling is how many parallel streams one fetch may open. It is a
// ceiling, not a target: the download package decides what a size deserves.
const streamCeiling = 4

// streamLifetime bounds a fetch nobody is reading any more. A stream that is
// being read is bounded by the reader, not by this.
const streamLifetime = 30 * time.Minute

// Bound both kinds of bookkeeping when a player disappears without closing.
// Evicting a resume map only costs a refetch, never a deletion of cached data.
const maxPausedMedia = 64
const maxStreamPlays = 128

// streamTries is how many times one wait starts a fetch again before it gives
// up and tells the reader. A link that fails once is not a file that cannot be
// fetched.
const streamTries = 3

// errStreamClosed is a read that was waiting when the stream was let go.
var errStreamClosed = errors.New("this media is no longer being fetched")

// MediaProgress is one report of a media file arriving. It carries no file name
// and no chat title: the page already knows which card it drew.
type MediaProgress struct {
	Peer    string `json:"peer"`
	ID      int    `json:"id"`
	Present int64  `json:"present"`
	Total   int64  `json:"total"`
}

// streamRun is one fetch in flight: the parts it covers, and the way to stop
// it when nobody is waiting on those parts any more.
type streamRun struct {
	// id is the run's own identity. Cleanup matches on it rather than on the
	// range, because a new run for the same range may already have replaced
	// this one by the time its goroutine takes the lock - and a cleanup that
	// matched by range would remove the new run and leave it unsweepable.
	id       int
	from, to int
	cancel   context.CancelFunc
}

// MediaStream is one attachment arriving while it is watched.
type MediaStream struct {
	path string
	mime string
	size int64

	peer    string
	id      int
	cacheID string

	loc   tg.InputFileLocationClass
	build func(tg.InputFileLocationClass) (*downloader.Builder, error)
	// rangeFetch is a fetch with no network behind it, for the tests that watch
	// a fetch arrive and stop without Telegram. Nil in a real run.
	rangeFetch func(ctx context.Context, begin, finish int64) error
	release    func()
	save       func(path, mime string, size int64) error
	reportTo   func(MediaProgress)
	retire     func(*MediaStream)

	file *os.File
	ctx  context.Context
	stop context.CancelFunc

	// Players can share a fetch and close in any order. Readers below only
	// count individual disk reads, so they cannot represent an idle player.
	plays     map[string]struct{}
	untracked bool

	mu          sync.Mutex
	changed     chan struct{}
	have        []bool
	inflight    []bool
	waiting     []int
	runs        []streamRun
	nextRun     int
	present     int64
	readers     int
	wholeFile   bool
	retired     bool
	closed      bool
	err         error
	lastReport  time.Time
	lastPercent int64
}

// Path is where the file is, whole or not.
func (s *MediaStream) Path() string { return s.path }

// Mime is what the file is.
func (s *MediaStream) Mime() string { return s.mime }

// usePlay registers the first player on a newly constructed stream.
func (s *MediaStream) usePlay(play string) {
	s.takePlay(play)
}

// takePlay joins a live stream. Duplicate registrations count once.
func (s *MediaStream) takePlay(play string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.retired {
		return false
	}
	if s.plays == nil {
		s.plays = make(map[string]struct{})
	}
	if _, exists := s.plays[play]; !exists && len(s.plays) >= maxStreamPlays {
		// Lost closes must not grow the set forever. If we lose track of an
		// owner, leave teardown to completion or the existing lifetime limit.
		s.untracked = true
	} else {
		s.plays[play] = struct{}{}
	}
	return true
}

// Size is how big the file is, which is known before any of it has arrived.
func (s *MediaStream) Size() int64 { return s.size }

// Present is how many of its bytes are here now.
func (s *MediaStream) Present() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.present
}

// Complete says whether every byte is here.
func (s *MediaStream) Complete() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.present >= s.size
}

// ReadAt answers bytes at an offset, waiting for any that have not arrived. The
// loopback media server reads through it, so a player that asks for the first
// megabyte while the rest is still coming is given those bytes rather than an
// error, and a player that asks for the end of the file for an index is given
// it as soon as that part lands.
func (s *MediaStream) ReadAt(ctx context.Context, p []byte, off int64) (int, error) {
	if off < 0 || off >= s.size {
		return 0, io.EOF
	}
	want := int64(len(p))
	if off+want > s.size {
		want = s.size - off
	}
	if want <= 0 {
		return 0, io.EOF
	}
	if err := s.ensure(ctx, off, want); err != nil {
		return 0, err
	}
	file, err := s.readFile()
	if err != nil {
		return 0, err
	}
	defer s.doneFile()
	n, err := file.ReadAt(p[:want], off)
	if int64(n) == want {
		return n, nil
	}
	if err == nil || errors.Is(err, io.EOF) {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

// Close lets the stream go: a fetch still running is stopped and the file is
// closed. A file that was already whole stays on disk and stays in the cache.
func (s *MediaStream) Close() {
	s.mu.Lock()
	file, closed := s.closeLocked()
	s.mu.Unlock()
	if !closed {
		return
	}
	s.finishClose(file)
}

// closeLocked marks the stream closed and answers the handle to close, and
// whether this call is the one that closed it. It is separate from the teardown
// so a caller that must decide and close under one acquisition of the lock can
// do both without holding the lock across stop() and the file close.
func (s *MediaStream) closeLocked() (*os.File, bool) {
	if s.closed {
		return nil, false
	}
	s.closed = true
	s.retired = true
	s.broadcastLocked()
	file := s.file
	s.file = nil
	return file, true
}

// finishClose is the part of a close that runs outside the lock.
func (s *MediaStream) finishClose(file *os.File) {
	s.stop()
	if file != nil {
		_ = file.Close()
	}
	if s.retire != nil {
		s.retire(s)
	}
}

// pausedMedia is what a player that closed left behind: the parts that landed,
// so the next play of the same file carries on from there rather than starting
// again. It holds no file handle and no lease.
type pausedMedia struct {
	have    []bool
	present int64
	size    int64
	mod     time.Time
	at      time.Time
}

// pause stops this fetch and answers what had landed.
//
// It is the same teardown as Close - the runs are cancelled, the lease is
// released by the pass that held it, the file stays where it is - with the
// bookkeeping kept so a reopen can use it.
func (s *MediaStream) pauseFor(play string) (pausedMedia, bool) {
	s.mu.Lock()
	// The play is checked and the fetch closed under one acquisition of the
	// lock. A joining play that landed between a check and a close would
	// otherwise have its fetch stopped by a close meant for the play before it.
	_, known := s.plays[play]
	if !s.closed && !s.retired && known {
		delete(s.plays, play)
	}
	if s.closed || s.retired || !known || s.untracked || len(s.plays) != 0 {
		present := s.present
		s.mu.Unlock()
		return pausedMedia{present: present}, false
	}
	state := pausedMedia{have: append([]bool(nil), s.have...), present: s.present, size: s.size, at: time.Now()}
	// The record is tied to the file it was taken from. A same-length
	// replacement at the same path - another fetch, a restored file - is a
	// different file, and trusting the record would serve a video of the wrong
	// bytes that plays.
	if st, err := os.Stat(s.path); err == nil {
		state.mod = st.ModTime()
	}
	file, closed := s.closeLocked()
	s.mu.Unlock()
	if !closed {
		return pausedMedia{present: state.present}, false
	}
	s.finishClose(file)
	return state, true
}

// retireSelf lets the fetch go: it is dropped from the manager's map and its
// handle is closed as soon as nobody is reading through it, so a media cache
// that is pruned is not holding an open file the system cannot delete. A read
// that comes later opens the file again by itself.
func (s *MediaStream) retireSelf() {
	s.mu.Lock()
	s.retired = true
	if s.readers == 0 && s.file != nil {
		_ = s.file.Close()
		s.file = nil
	}
	s.mu.Unlock()
	if s.retire != nil {
		s.retire(s)
	}
}

// ensure waits until [off, off+want) is here, asking for whatever is missing.
// It is the one place a fetch is started, so the background pass and a reader
// cannot fetch the same part twice.
func (s *MediaStream) ensure(ctx context.Context, off, want int64) error {
	end := off + want
	if end > s.size {
		end = s.size
	}
	// A reader owns its exact requested part range until it returns. Wakes
	// from unrelated writes or fetches must not temporarily orphan its run.
	first, last := off/streamPart, (end-1)/streamPart
	s.mu.Lock()
	s.holdWaitLocked(first, last)
	defer func() {
		s.releaseWaitLocked(first, last)
		s.mu.Unlock()
	}()
	tries := 0
	for {
		if s.closed {
			return errStreamClosed
		}
		// A reader that has gone is not a reason to start a fetch.
		if err := ctx.Err(); err != nil {
			return err
		}
		if s.ctx.Err() != nil {
			return errStreamClosed
		}
		lo, hi, missing := s.missingLocked(off, end)
		if !missing {
			return nil
		}
		// The cap limits starts, not completed waits: the last attempt
		// must have a chance to deliver its bytes. Other readers' relevant
		// in-flight parts are also safe to wait for without starting more.
		if tries < streamTries && s.startFetchLocked(lo, hi) {
			tries++
		}
		if tries >= streamTries {
			pending := false
			for i := first; i <= last && i < int64(len(s.inflight)); i++ {
				if !s.have[i] && s.inflight[i] {
					pending = true
					break
				}
			}
			if !pending {
				if s.err != nil {
					return s.err
				}
				return errors.New("this media could not be fetched")
			}
		}
		changed := s.changed
		s.mu.Unlock()
		var waited error
		select {
		case <-ctx.Done():
			waited = ctx.Err()
		case <-s.ctx.Done():
			waited = errStreamClosed
		case <-changed:
		}
		s.mu.Lock()
		if waited != nil {
			return waited
		}
	}
}

// holdWaitLocked marks the parts this reader is waiting on, and
// releaseWaitLocked gives them back. Every hold is released on every way out of
// the wait, including the one where the retry cap is reached: a waiter that is
// never released is a part that looks watched for ever.
func (s *MediaStream) holdWaitLocked(lo, hi int64) {
	for i := lo; i <= hi && i < int64(len(s.waiting)); i++ {
		s.waiting[i]++
	}
}

func (s *MediaStream) releaseWaitLocked(lo, hi int64) {
	for i := lo; i <= hi && i < int64(len(s.waiting)); i++ {
		if s.waiting[i] > 0 {
			s.waiting[i]--
		}
	}
}

// missingLocked finds the run of parts in [off, end) that are not here.
func (s *MediaStream) missingLocked(off, end int64) (lo, hi int64, missing bool) {
	first := int(off / streamPart)
	last := int((end - 1) / streamPart)
	if last >= len(s.have) {
		last = len(s.have) - 1
	}
	for i := first; i <= last; i++ {
		if s.have[i] {
			if missing {
				return lo, hi, true
			}
			continue
		}
		if !missing {
			lo, missing = int64(i), true
		}
		hi = int64(i)
	}
	return lo, hi, missing
}

// startFetchLocked asks for the parts [lo, hi] and returns at once. A part
// already being fetched is left to that fetch.
func (s *MediaStream) startFetchLocked(lo, hi int64) bool {
	s.sweepOrphansLocked()
	started := false
	run := -1
	for i := lo; i <= hi; i++ {
		if i < 0 || int(i) >= len(s.inflight) {
			continue
		}
		if s.have[i] || s.inflight[i] {
			if run >= 0 {
				s.spawnLocked(run, int(i))
				started = true
				run = -1
			}
			continue
		}
		s.inflight[i] = true
		if run < 0 {
			run = int(i)
		}
	}
	if run >= 0 {
		s.spawnLocked(run, int(hi)+1)
		started = true
	}
	return started
}

// spawnLocked starts one fetch for the parts [from, to).
func (s *MediaStream) spawnLocked(from, to int) {
	begin := int64(from) * streamPart
	finish := int64(to) * streamPart
	if finish > s.size {
		finish = s.size
	}
	if finish <= begin {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	s.nextRun++
	id := s.nextRun
	s.runs = append(s.runs, streamRun{id: id, from: from, to: to, cancel: cancel})
	go s.fetch(ctx, id, begin, finish)
}

// finishRunLocked takes one run out of the books and frees the parts only it
// was fetching. It matches the run by its own identity, never by its range.
func (s *MediaStream) finishRunLocked(id int, begin, finish int64) {
	kept := make([]streamRun, 0, len(s.runs))
	for _, run := range s.runs {
		if run.id == id {
			continue
		}
		kept = append(kept, run)
	}
	s.runs = kept
	for i := int(begin / streamPart); int64(i)*streamPart < finish && i < len(s.inflight); i++ {
		if !s.coveredLocked(i) {
			s.inflight[i] = false
		}
	}
}

// coveredLocked says whether any run still covers one part.
func (s *MediaStream) coveredLocked(part int) bool {
	for _, run := range s.runs {
		if part >= run.from && part < run.to {
			return true
		}
	}
	return false
}

// sweepOrphansLocked stops every fetch whose parts nobody is waiting on. The
// background pass always has a waiter - it is the loop that started it - so
// this only ever stops the fetch a seek left behind.
func (s *MediaStream) sweepOrphansLocked() {
	// The orphans are collected first and cancelled afterwards: cancelling one
	// inside the walk rewrites the slice the walk is reading, and the run after
	// it is then dropped from the books or listed twice.
	var orphans []streamRun
	kept := make([]streamRun, 0, len(s.runs))
	for _, run := range s.runs {
		orphan := true
		for i := run.from; i < run.to && i < len(s.waiting); i++ {
			if s.waiting[i] > 0 {
				orphan = false
				break
			}
		}
		if orphan {
			orphans = append(orphans, run)
			continue
		}
		kept = append(kept, run)
	}
	s.runs = kept
	for _, run := range orphans {
		run.cancel()
		s.finishRunLocked(run.id, int64(run.from)*streamPart, int64(run.to)*streamPart)
	}
}

// fetch downloads [begin, finish) into the file. begin is on a part boundary.
func (s *MediaStream) fetch(ctx context.Context, id int, begin, finish int64) {
	err := s.transfer(ctx, begin, finish)
	s.mu.Lock()
	s.finishRunLocked(id, begin, finish)
	if err != nil && s.err == nil && !s.closed && s.ctx.Err() == nil && !errors.Is(err, context.Canceled) {
		s.err = err
	}
	s.broadcastLocked()
	s.mu.Unlock()
}

// transfer is one ranged fetch. The size handed to the downloader is the end of
// the range, because that is what tells it where to stop.
func (s *MediaStream) transfer(ctx context.Context, begin, finish int64) error {
	if s.rangeFetch != nil {
		return s.rangeFetch(ctx, begin, finish)
	}
	builder, err := s.build(s.loc)
	if err != nil {
		return err
	}
	threads := download.Parallel(finish-begin, streamCeiling)
	_, err = builder.WithOffset(begin).WithSize(finish).WithThreads(threads).Parallel(ctx, &streamWriter{s: s})
	return err
}

// run is the background pass: the last part, then the file from the front. A
// reader that needs something ahead of the front asks for it itself, so this
// pass is only ever the cheap direction.
func (s *MediaStream) run() {
	defer func() {
		s.release()
		// A fetch that stopped with the file not whole - a link that kept
		// failing, or the lifetime running out - is dropped from the map, so
		// the next press of play starts a fresh fetch instead of joining a dead
		// one. The bytes that are here stay readable either way.
		if !s.Complete() {
			s.retireSelf()
		}
	}()
	parts := len(s.have)
	if parts > 1 {
		if err := s.ensure(s.ctx, int64(parts-1)*streamPart, streamPart); err != nil {
			return
		}
	}
	for i := 0; i < parts; i++ {
		if s.ctx.Err() != nil {
			return
		}
		if err := s.ensure(s.ctx, int64(i)*streamPart, streamPart); err != nil {
			return
		}
	}
	s.whole()
}

// whole records a finished file in the cache, so the next open reads it from
// disk instead of asking Telegram again, and lets the fetch go. The handle is
// closed as soon as nobody is reading through it, and opened again on the next
// read, so a session that has watched a hundred videos is not holding a hundred
// files open.
func (s *MediaStream) whole() {
	s.mu.Lock()
	file := s.file
	s.mu.Unlock()
	if file != nil {
		_ = file.Sync()
	}
	if s.save != nil {
		if err := s.save(s.path, s.mime, s.size); err != nil {
			return
		}
	}
	s.mu.Lock()
	s.wholeFile = true
	s.mu.Unlock()
	s.retireSelf()
	s.report(true)
}

// readFile is the handle a read goes through, and counts the reader so a file
// that is whole is only closed when the last of them has let go.
func (s *MediaStream) readFile() (*os.File, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errStreamClosed
	}
	if s.file == nil {
		flags := os.O_RDWR
		if s.wholeFile {
			flags = os.O_RDONLY
		}
		file, err := os.OpenFile(s.path, flags, 0o600)
		if err != nil {
			return nil, err
		}
		s.file = file
	}
	s.readers++
	return s.file, nil
}

// doneFile lets a read go, closing a whole file behind the last reader.
func (s *MediaStream) doneFile() {
	s.mu.Lock()
	if s.readers > 0 {
		s.readers--
	}
	if s.readers == 0 && (s.wholeFile || s.retired) && s.file != nil && !s.closed {
		_ = s.file.Close()
		s.file = nil
	}
	s.mu.Unlock()
}

// mark records the bytes one write landed.
func (s *MediaStream) mark(off, n int64) {
	i := int(off / streamPart)
	s.mu.Lock()
	if i >= 0 && i < len(s.have) && !s.have[i] {
		s.have[i] = true
		s.present += n
		if s.present > s.size {
			s.present = s.size
		}
	}
	s.broadcastLocked()
	s.mu.Unlock()
	s.report(false)
}

// report publishes progress, no more than a few times a second: a progress bar
// that costs more than the download is not progress.
func (s *MediaStream) report(final bool) {
	s.mu.Lock()
	present, total := s.present, s.size
	now := time.Now()
	percent := int64(0)
	if total > 0 {
		percent = present * 100 / total
	}
	quiet := now.Sub(s.lastReport) < 200*time.Millisecond && percent == s.lastPercent
	if !final && quiet {
		s.mu.Unlock()
		return
	}
	s.lastReport, s.lastPercent = now, percent
	closed := s.closed
	s.mu.Unlock()
	if closed || s.reportTo == nil {
		return
	}
	s.reportTo(MediaProgress{Peer: s.peer, ID: s.id, Present: present, Total: total})
}

// broadcastLocked wakes every reader waiting on this stream.
func (s *MediaStream) broadcastLocked() {
	close(s.changed)
	s.changed = make(chan struct{})
}

// streamWriter is what a ranged fetch writes through. It refuses anything that
// is not a whole aligned part of this file, so a broken answer from the network
// cannot put bytes somewhere a reader would trust.
type streamWriter struct {
	s *MediaStream
}

func (w *streamWriter) WriteAt(p []byte, off int64) (int, error) {
	s := w.s
	if off < 0 || off%streamPart != 0 || off >= s.size {
		return 0, io.ErrShortWrite
	}
	want := min(streamPart, s.size-off)
	if int64(len(p)) != want {
		return 0, io.ErrShortWrite
	}
	// The handle is read under the same lock that closes it: a write that took
	// the pointer outside the lock would be a data race with Close and whole.
	s.mu.Lock()
	file, closed := s.file, s.closed
	s.mu.Unlock()
	if closed || file == nil {
		return 0, errStreamClosed
	}
	n, err := file.WriteAt(p, off)
	if err != nil {
		return n, err
	}
	if int64(n) != want {
		// A part is landed when its bytes are here, and only then. The file is
		// opened at its full length, so a part marked on a short write is a
		// video of zeros that plays and reports success.
		return n, io.ErrShortWrite
	}
	s.mark(off, want)
	return n, nil
}

// OpenStream starts fetching one attachment and answers before it is whole. A
// second call for the same media joins the fetch already running rather than
// starting a second one, and a media the cache already holds whole is answered
// from disk with nothing to wait for.
func (m *Manager) OpenStream(peerKey string, msgID int, play string) (*MediaStream, error) {
	if err := safePeerKey(peerKey); err != nil {
		return nil, err
	}
	msg, err := m.st.GetMessage(peerKey, msgID)
	if err != nil {
		return nil, fmt.Errorf("message not cached")
	}
	if msg.MediaJSON == "" {
		return nil, fmt.Errorf("message has no media")
	}
	var info MediaInfo
	if err := json.Unmarshal([]byte(msg.MediaJSON), &info); err != nil {
		return nil, err
	}
	if info.Size <= 0 {
		return nil, fmt.Errorf("this media does not say how big it is")
	}
	cacheID := fmt.Sprintf("%s:%d:full", peerKey, msgID)
	if live := m.streamFor(cacheID); live != nil {
		if m.testHookStream != nil {
			m.testHookStream("reuse", live)
		}
		// A second play of the same media joins the current fetch and gets
		// its own lifetime. The lookup above is only a hint:
		// the fetch it found can be retired before it is used, so the reuse
		// re-checks it under the lock that retires, and a fetch that is gone
		// falls through to a new one rather than being handed back retired.
		if again := m.reuseStream(cacheID, play); again != nil {
			return again, nil
		}
	}
	dir := filepath.Join(m.dir, "media")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	// The file name is a hash of the peer key rather than the key itself: it
	// keeps two chats' files apart without a key choosing any part of a path.
	sum := sha256.Sum256([]byte(peerKey))
	path, err := containedIn(dir, filepath.Join(dir, fmt.Sprintf("%x_%d_full%s", sum[:16], msgID, extFor(info))))
	if err != nil {
		return nil, err
	}
	parts := int((info.Size + streamPart - 1) / streamPart)
	have := make([]bool, parts)
	whole := false
	// A file the cache holds whole is answered from disk: nothing is fetched and
	// nothing waits.
	if cached, ok := m.st.MediaPath(cacheID); ok {
		if st, statErr := os.Stat(cached); statErr == nil && st.Size() == info.Size {
			path, whole = cached, true
			for i := range have {
				have[i] = true
			}
		}
	}
	// A player that closed left the parts that landed. The next play of the same
	// file starts from there instead of from the beginning.
	var present int64
	if !whole {
		present = m.resumeParts(cacheID, info.Size, path, have)
	}
	mime := mimeFor(info, path, false)
	// A file that is already here is not opened until somebody reads it, and
	// then it is opened for reading and closed again behind them.
	var file *os.File
	if !whole {
		file, err = os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
		if err != nil {
			return nil, err
		}
		// The file is opened at its full length so a part can be written where
		// it belongs without anything being shifted. Only parts that have
		// actually landed are ever read.
		if err := file.Truncate(info.Size); err != nil {
			_ = file.Close()
			return nil, err
		}
	}
	build, err := m.mediaDownloader()
	if err != nil {
		if file != nil {
			_ = file.Close()
		}
		return nil, err
	}
	loc, err := fileLocation(info, false)
	if err != nil {
		if file != nil {
			_ = file.Close()
		}
		return nil, err
	}
	sctx, stop := context.WithTimeout(context.Background(), streamLifetime)
	s := &MediaStream{
		path: path, mime: mime, size: info.Size,
		peer: peerKey, id: msgID, cacheID: cacheID,
		loc: loc, build: build,
		file: file, ctx: sctx, stop: stop,
		changed:   make(chan struct{}),
		have:      have,
		inflight:  make([]bool, parts),
		waiting:   make([]int, parts),
		wholeFile: whole,
		present:   present,
	}
	if whole {
		s.present = info.Size
		s.release = func() {}
	} else {
		s.release = m.AcquireMedia()
	}
	s.save = func(p, mi string, size int64) error { return m.st.SetMediaPath(cacheID, p, mi, size) }
	s.reportTo = func(p MediaProgress) {
		if m.hub != nil {
			m.hub.Publish(Event{Type: "media_progress", Data: p})
		}
	}
	s.retire = func(x *MediaStream) { m.retireStream(cacheID, x) }
	if whole {
		return s, nil
	}
	if m.testHookStream != nil {
		m.testHookStream("insert", nil)
	}
	other := m.keepStream(cacheID, s, play)
	if m.testHookStream != nil {
		m.testHookStream("kept", other)
	}
	if other != nil {
		// keepStream attached this play under the lock it also retires under,
		// so a fetch that is gone by then was never attached to it. Nothing is
		// done to `other` here: attaching it a second time outside that lock is
		// the check-then-act this is written to avoid.
		s.Close()
		// This fetch never started, so run's deferred release never runs, and
		// the media lease it took when it was built would be held until the
		// process ended: clearing the cache waits on it. It is given back here,
		// and it cannot be given back twice because run never ran.
		s.release()
		return other, nil
	}
	go s.run()
	return s, nil
}

// reuseStream registers another player on a live fetch.
// The lookup, the liveness check and the play all happen under the lock
// that retires a fetch, so a reopen cannot resume with a stream that was
// retired between being found and being used - the window a check-then-act
// leaves open, and the one a player that closed lands in.
func (m *Manager) reuseStream(cacheID, play string) *MediaStream {
	m.streamMu.Lock()
	defer m.streamMu.Unlock()
	s := m.streams[cacheID]
	if s == nil || !s.takePlay(play) {
		return nil
	}
	return s
}

// streamFor is the fetch already running for one media, if there is one.
func (m *Manager) streamFor(cacheID string) *MediaStream {
	m.streamMu.Lock()
	defer m.streamMu.Unlock()
	return m.streams[cacheID]
}

// keepStream records a fetch under its media and attaches this play to the
// fetch that is already there, all in one critical section, so two requests a
// moment apart cannot fetch the same file twice and a play cannot be attached
// to a fetch that was retired between the lookup and the attach. A fetch that
// lost its life in that gap is dropped rather than joined, and the caller's own
// fetch takes its place.
func (m *Manager) keepStream(cacheID string, s *MediaStream, play string) *MediaStream {
	m.streamMu.Lock()
	defer m.streamMu.Unlock()
	if m.streams == nil {
		m.streams = map[string]*MediaStream{}
	}
	if other := m.streams[cacheID]; other != nil {
		if other.takePlay(play) {
			return other
		}
		delete(m.streams, cacheID)
	}
	// The caller's own fetch takes its play in the same critical section that
	// records it. A play set before the record, or after it, leaves a window
	// where the fetch is running with no play to name it and the close for that
	// play cannot stop it.
	s.usePlay(play)
	m.streams[cacheID] = s
	return nil
}

// retireStream drops a fetch that is over or was let go.
func (m *Manager) retireStream(cacheID string, s *MediaStream) {
	if m.testHookStream != nil {
		m.testHookStream("retire", s)
	}
	m.streamMu.Lock()
	defer m.streamMu.Unlock()
	if m.streams[cacheID] == s {
		delete(m.streams, cacheID)
	}
}

// PauseStream stops fetching one media because its player closed, and answers
// how much of it had arrived.
//
// Playing a video pulls the whole file, so a person who closes the player at ten
// seconds should not be paying for the rest of it. The bytes that landed stay
// readable, and the next play of the same file carries on from them.
func (m *Manager) PauseStream(peerKey string, msgID int, play string) (int64, bool) {
	if err := safePeerKey(peerKey); err != nil {
		return 0, false
	}
	cacheID := fmt.Sprintf("%s:%d:full", peerKey, msgID)
	if s := m.streamFor(cacheID); s != nil {
		// A close that arrives after the same video was reopened is a player
		// that has already gone: pauseFor checks the play and closes the fetch
		// under one lock, so a play that joins in between cannot be stopped by
		// the close meant for the one before it.
		state, ok := s.pauseFor(play)
		if !ok {
			return state.present, false
		}
		if state.present > 0 && state.present < state.size && !state.mod.IsZero() {
			m.rememberPaused(cacheID, state, time.Now())
		}
		return state.present, true
	}
	// A fetch that was already let go has nothing to stop, and saying so is not
	// a failure: the page asked for the file to stop arriving and it has.
	m.streamMu.Lock()
	state, ok := m.paused[cacheID]
	if ok && time.Since(state.at) > streamLifetime {
		delete(m.paused, cacheID)
		ok = false
	}
	m.streamMu.Unlock()
	if !ok {
		return 0, false
	}
	return state.present, true
}

func (m *Manager) rememberPaused(cacheID string, state pausedMedia, now time.Time) {
	m.streamMu.Lock()
	defer m.streamMu.Unlock()
	if m.paused == nil {
		m.paused = make(map[string]pausedMedia)
	}
	oldest := ""
	for key, item := range m.paused {
		if now.Sub(item.at) > streamLifetime {
			delete(m.paused, key)
			continue
		}
		if oldest == "" || item.at.Before(m.paused[oldest].at) {
			oldest = key
		}
	}
	// A slower close can finish after another player has already reopened
	// or paused this file. Do not replace that player's progress.
	previous, exists := m.paused[cacheID]
	if m.streams[cacheID] != nil || now.Sub(state.at) > streamLifetime || (exists && !state.at.After(previous.at)) {
		return
	}
	if !exists && len(m.paused) >= maxPausedMedia {
		if !state.at.After(m.paused[oldest].at) {
			return
		}
		delete(m.paused, oldest)
	}
	m.paused[cacheID] = state
}

// resumeParts fills a fresh fetch's bookkeeping from what a closed player left,
// and answers how many bytes are already here. A media with nothing left for it
// answers zero and is fetched from the beginning.
func (m *Manager) resumeParts(cacheID string, size int64, path string, have []bool) int64 {
	resumed := m.takePaused(cacheID, size, path)
	if resumed == nil {
		return 0
	}
	copy(have, resumed.have)
	return resumed.present
}

// takePaused answers what a closed player left for one media, and forgets it: a
// resume is used once. A record that no longer matches the file on disk - the
// cache was cleared, the profile signed out, the file replaced - is dropped
// rather than trusted, because a part marked here that is not on disk is a video
// of zeros that plays.
func (m *Manager) takePaused(cacheID string, size int64, path string) *pausedMedia {
	m.streamMu.Lock()
	state, ok := m.paused[cacheID]
	delete(m.paused, cacheID)
	m.streamMu.Unlock()
	if !ok || state.size != size || len(state.have) == 0 || time.Since(state.at) > streamLifetime {
		return nil
	}
	if st, err := os.Stat(path); err != nil || st.Size() != size || !st.ModTime().Equal(state.mod) {
		return nil
	}
	return &state
}
