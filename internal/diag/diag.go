// Package diag keeps the few failures a support paste has to carry: the last
// warnings and errors the core wrote, and the last failed upload and thumbnail
// with the facts needed to tell them apart. The log file already holds
// everything, but a log is read by nobody at the moment something breaks, and
// the noisy lines push the failure out of the window a paste copies.
package diag

import (
	"fmt"
	"log"
	"sort"
	"sync"
	"time"
)

// Level is how much the core writes. Errors and warnings are the default: they
// are what a support log needs, and debug chatter is what buries them.
type Level int

const (
	LevelError Level = iota
	LevelWarn
	LevelInfo
	LevelDebug
)

func (l Level) String() string {
	switch l {
	case LevelError:
		return "error"
	case LevelWarn:
		return "warn"
	case LevelInfo:
		return "info"
	case LevelDebug:
		return "debug"
	}
	return "unknown"
}

// ParseLevel reads a level name. Anything else is an error, so a typo shows up
// instead of silently leaving the log at the default.
func ParseLevel(s string) (Level, error) {
	switch s {
	case "", "warn", "warning", "WARN", "WARNING":
		return LevelWarn, nil
	case "error", "ERROR", "err":
		return LevelError, nil
	case "info", "INFO":
		return LevelInfo, nil
	case "debug", "DEBUG":
		return LevelDebug, nil
	}
	return LevelWarn, fmt.Errorf("unknown log level %q: use error, warn, info or debug", s)
}

var (
	mu    sync.Mutex
	level = LevelWarn
)

// SetLevel changes what the core writes from now on.
func SetLevel(l Level) {
	mu.Lock()
	defer mu.Unlock()
	level = l
}

// Current is the level in force.
func Current() Level {
	mu.Lock()
	defer mu.Unlock()
	return level
}

// Enabled says whether a record at this level is written.
func Enabled(l Level) bool { return l <= Current() }

// Entry is one warning or error the core wrote.
type Entry struct {
	At    time.Time `json:"at"`
	Level string    `json:"level"`
	Op    string    `json:"op"`
	Peer  string    `json:"peer,omitempty"`
	Msg   string    `json:"msg"`
}

// RingSize is how many warnings and errors are kept.
const RingSize = 50

var ring []Entry

// Add keeps a warning or an error. Anything below a warning is dropped here on
// purpose: this ring is what a paste shows first, and debug lines are what it
// exists to keep out.
func Add(l Level, op, peer, msg string) {
	if l > LevelWarn {
		return
	}
	e := Entry{At: time.Now(), Level: l.String(), Op: op, Peer: peer, Msg: Redact(msg)}
	mu.Lock()
	defer mu.Unlock()
	ring = append(ring, e)
	if len(ring) > RingSize {
		ring = ring[len(ring)-RingSize:]
	}
}

// Warnf records a warning, formatted.
func Warnf(op, peer, format string, args ...any) {
	Add(LevelWarn, op, peer, fmt.Sprintf(format, args...))
}

// Errorf records an error, formatted.
func Errorf(op, peer, format string, args ...any) {
	Add(LevelError, op, peer, fmt.Sprintf(format, args...))
}

// Entries is the ring, oldest first.
func Entries() []Entry {
	mu.Lock()
	defer mu.Unlock()
	out := make([]Entry, len(ring))
	copy(out, ring)
	return out
}

// Failure is one failed operation, kept until the next success of the same
// kind. It carries the facts that tell "the file was refused" apart from "the
// connection went away": what was sent, how big, which peer, and what the
// server said.
type Failure struct {
	Op        string    `json:"op"`
	Peer      string    `json:"peer"`
	Size      int64     `json:"size"`
	Mime      string    `json:"mime"`
	RequestID string    `json:"request_id"`
	Err       string    `json:"error"`
	At        time.Time `json:"at"`
}

// Operations whose last failure is kept.
const (
	OpUpload    = "upload"
	OpThumbnail = "thumbnail"
)

var failures = map[string]Failure{}

// Fail records a failure, replacing any earlier one for the same operation.
// The error text is redacted here, at the point it is kept, so a paste cannot
// carry a media URL's access hash even if the interface changes later.
func Fail(f Failure) {
	if f.At.IsZero() {
		f.At = time.Now()
	}
	f.Err = Redact(f.Err)
	mu.Lock()
	defer mu.Unlock()
	failures[f.Op] = f
}

// Clear drops the failure for an operation, because it just worked.
func Clear(op string) {
	mu.Lock()
	defer mu.Unlock()
	delete(failures, op)
}

// Failures is every kept failure, upload first, so the paste has a stable
// order whatever order things broke in.
func Failures() []Failure {
	mu.Lock()
	defer mu.Unlock()
	out := make([]Failure, 0, len(failures))
	for _, f := range failures {
		out = append(out, f)
	}
	rank := func(op string) int {
		if op == OpUpload {
			return 0
		}
		if op == OpThumbnail {
			return 1
		}
		return 2
	}
	sort.Slice(out, func(i, j int) bool {
		if ri, rj := rank(out[i].Op), rank(out[j].Op); ri != rj {
			return ri < rj
		}
		return out[i].Op < out[j].Op
	})
	return out
}

// Reset clears everything. Tests use it; nothing in the running core should.
func Reset() {
	mu.Lock()
	defer mu.Unlock()
	ring = nil
	failures = map[string]Failure{}
	level = LevelWarn
}

// LogError writes one line about a failure: what step it was, the error's type,
// and the error's own text only when debug was asked for.
//
// An error is the one value in a program that can echo a parameter straight
// back - a query, a file name, a caption - which is why it is the field the log
// rule refuses by default. A support log still needs to say a step failed and
// what kind of failure it was, so the type is always written and the text is
// kept for the case where somebody has already chosen to read everything.
func LogError(what string, err error) {
	if err == nil {
		return
	}
	if Enabled(LevelDebug) {
		log.Printf("%s: %v", what, err)
		return
	}
	log.Printf("%s (%T)", what, err)
}
