// Package diag configures local logging and counts non-identifying support outcomes.
package diag

import (
	"fmt"
	"sync"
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
