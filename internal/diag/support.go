package diag

import "sync"

const CountLimit = 1000

type Operation uint8

const (
	Upload Operation = iota
	Thumbnail
)

type Outcome string

const (
	OK               Outcome = "ok"
	Offline          Outcome = "offline"
	TimedOut         Outcome = "timeout"
	RateLimited      Outcome = "rate_limited"
	ExpiredReference Outcome = "expired_reference"
	Refused          Outcome = "refused"
	Unknown          Outcome = "unknown"
)

type Summary struct {
	Successes   int     `json:"successes"`
	Failures    int     `json:"failures"`
	LastFailure Outcome `json:"last_failure,omitempty"`
}

type Snapshot struct {
	Upload    Summary `json:"upload"`
	Thumbnail Summary `json:"thumbnail"`
}

// Collector owns only bounded aggregates for one profile manager. It cannot
// retain raw errors, identifiers, messages, user strings, or log records.
type Collector struct {
	mu       sync.Mutex
	snapshot Snapshot
}

func (c *Collector) Record(op Operation, outcome Outcome) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var bucket *Summary
	switch op {
	case Upload:
		bucket = &c.snapshot.Upload
	case Thumbnail:
		bucket = &c.snapshot.Thumbnail
	default:
		return
	}
	if outcome == OK {
		bucket.Successes = min(CountLimit, bucket.Successes+1)
		return
	}
	switch outcome {
	case Offline, TimedOut, RateLimited, ExpiredReference, Refused:
	default:
		outcome = Unknown
	}
	bucket.Failures = min(CountLimit, bucket.Failures+1)
	bucket.LastFailure = outcome
}

func (c *Collector) Snapshot() Snapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshot
}

func (c *Collector) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.snapshot = Snapshot{}
}
