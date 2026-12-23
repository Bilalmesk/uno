// Package download is the download engine's brain, without the network.
//
// Telegram's upload.getFile is strict about the shape of a read: offset and
// limit must be multiples of 4 KB, and one request must not straddle a 1 MB
// boundary. Getting that wrong is not a slow download, it is a rejected one.
// So the geometry lives here, where it can be tested, and the network layer
// above it only sends what this package planned.
package download

import (
	"fmt"
	"sync"
	"time"
)

const (
	// PartSize is the unit a file is fetched in: 512 KB, which is a multiple of
	// 4 KB and divides 1 MB, so a part never straddles a window.
	PartSize = 512 * 1024
	// Window is the 1 MB boundary a single request may not cross.
	Window = 1024 * 1024
	// MinParallelSize is where more than one stream starts to pay for itself.
	// Below it the bookkeeping costs more than it saves.
	MinParallelSize = 20 * 1024 * 1024
	// MaxParallel is a starting point, not a rule. The real ceiling belongs to
	// the account and the data centre, and it is discovered by backing off when
	// Telegram says so, never assumed from a table.
	MaxParallel = 4
)

// Part is one range of a file to fetch.
type Part struct {
	Index  int   `json:"index"`
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
}

// Grid works out how a file of this size is divided.
func Grid(size int64) (partSize int64, total int, err error) {
	if size <= 0 {
		return 0, 0, fmt.Errorf("a file of %d bytes has no parts", size)
	}
	total = int((size + PartSize - 1) / PartSize)
	return PartSize, total, nil
}

// NextParts returns up to want parts that are not on disk yet, lowest index
// first. This is what keeps a resumed download parallel: it asks for the holes
// in the bitmap, not for everything after a byte count.
func NextParts(partSize int64, total int, done []bool, want int) []Part {
	if partSize <= 0 || total <= 0 || want <= 0 {
		return nil
	}
	out := make([]Part, 0, want)
	for i := 0; i < total && len(out) < want; i++ {
		if i < len(done) && done[i] {
			continue
		}
		out = append(out, Part{Index: i, Offset: int64(i) * partSize, Length: partSize})
	}
	return out
}

// TrimmedPart is a part with its length cut to the real file size, which the
// last part needs: a 4 MB file plus one byte has a final part of one byte.
func TrimmedPart(p Part, size int64) Part {
	if p.Offset+p.Length > size {
		p.Length = size - p.Offset
	}
	return p
}

// Align clamps a request to the rules: the offset rounds down to 4 KB, the
// length rounds up to 4 KB, and the read stops at the next 1 MB boundary.
//
// This is what a player's byte range turns into, and it is also what a part
// goes through before it is sent, so there is one implementation of the rule.
func Align(offset, length int64) (int64, int64) {
	if offset < 0 {
		offset = 0
	}
	if length <= 0 {
		return offset, 0
	}
	const align = 4096
	end := offset + length // the end the caller asked for, before rounding
	offset -= offset % align
	windowEnd := (offset/Window + 1) * Window
	if end > windowEnd {
		end = windowEnd
	}
	if rem := (end - offset) % align; rem != 0 {
		end += align - rem
	}
	if end > windowEnd {
		end = windowEnd
	}
	if end <= offset {
		return offset, 0
	}
	return offset, end - offset
}

// Gate is one pause shared by every stream in the app.
//
// Telegram throttles per method on the client, so every worker's GetFile call
// draws from the same allowance. Sleeping in one worker while the others keep
// sending just extends the throttle, so all of them wait on one timestamp.
type Gate struct {
	// mu guards the pause itself. Every bulk path in the app waits on this one
	// gate while another path notes a throttle on it, so the timestamp is read
	// and written from different goroutines: without the lock the race detector
	// is right to call it a data race, and a waiter could read the pause in the
	// middle of it being extended.
	mu     sync.Mutex
	until  time.Time
	reason string
}

// Note extends the pause. The extra second keeps the next burst off the
// throttle boundary, so it does not immediately trip again.
func (g *Gate) Note(wait time.Duration, reason string) {
	until := time.Now().Add(wait + time.Second)
	g.mu.Lock()
	defer g.mu.Unlock()
	if until.After(g.until) {
		g.until = until
		g.reason = reason
	}
}

// Until is when the pause ends, for storing it across a restart.
func (g *Gate) Until() (time.Time, string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.until, g.reason
}

// Restore puts back a pause that was in force when the app closed. Without it a
// relaunch mid-throttle hammers the account again.
func (g *Gate) Restore(until time.Time, reason string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if until.After(g.until) {
		g.until = until
		g.reason = reason
	}
}

// paused reports how long is left, under the lock.
func (g *Gate) paused() time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	return time.Until(g.until)
}

// Wait blocks until the pause is over. It sleeps in short slices so a cancel is
// noticed in a quarter of a second rather than after a full throttle.
func (g *Gate) Wait(cancelled func() bool) bool {
	for {
		left := g.paused()
		if left <= 0 {
			return true
		}
		if cancelled != nil && cancelled() {
			return false
		}
		sleep := left
		if sleep > 250*time.Millisecond {
			sleep = 250 * time.Millisecond
		}
		time.Sleep(sleep)
	}
}

// Parallel decides how many streams to open for a file. One for anything
// small, and never more than the caller allows.
func Parallel(size int64, ceiling int) int {
	if size < MinParallelSize {
		return 1
	}
	if ceiling <= 0 || ceiling > MaxParallel {
		ceiling = MaxParallel
	}
	return ceiling
}
