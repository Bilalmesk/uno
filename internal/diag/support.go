package diag

import (
	"sync"
	"time"
)

const SupportLimit = 1000

type SupportOperation uint8

const (
	SupportUpload SupportOperation = iota
	SupportThumbnail
)

type SupportOutcome string

const (
	SupportOK        SupportOutcome = "ok"
	SupportOffline   SupportOutcome = "offline"
	SupportTimeout   SupportOutcome = "timeout"
	SupportLimited   SupportOutcome = "rate_limited"
	SupportReference SupportOutcome = "expired_reference"
	SupportRefused   SupportOutcome = "refused"
	SupportUnknown   SupportOutcome = "unknown"
)

type SupportFailure struct {
	Category SupportOutcome `json:"category"`
	Elapsed  string         `json:"elapsed"`
	Source   string         `json:"source_size"`
	// The facts a category cannot carry. A category says "refused"; the error
	// string says which refusal, and that is what makes the report useful for
	// the upload and thumbnail faults this exists to explain. The text is
	// redacted where it is kept, so a media URL's access hash cannot ride out
	// in it.
	//
	// Chat is a pseudonym, never the peer itself: eight hex characters of a
	// salted hash of the peer key, stable on this install so two failures in
	// one chat correlate, and meaningless anywhere else.
	Chat  string `json:"chat,omitempty"`
	Bytes int64  `json:"bytes"`
	Error string `json:"error,omitempty"`
}

type SupportSummary struct {
	Successes int             `json:"successes"`
	Failures  int             `json:"failures"`
	Last      *SupportFailure `json:"last_failure,omitempty"`
}

type SupportSnapshot struct {
	Upload    SupportSummary `json:"upload"`
	Thumbnail SupportSummary `json:"thumbnail"`
}

// ProfileSupport is owned by one manager, not the process-wide log. No
// identifiers, raw errors, timestamps or exact file sizes are stored.
type ProfileSupport struct {
	mu         sync.Mutex
	generation uint64
	value      SupportSnapshot
}

func (c *ProfileSupport) Generation() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.generation
}

func (c *ProfileSupport) Record(generation uint64, op SupportOperation, outcome SupportOutcome, chat string, bytes int64, elapsed time.Duration, errText string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if generation != c.generation {
		return // A former authorization completed this attempt late.
	}
	var summary *SupportSummary
	switch op {
	case SupportUpload:
		summary = &c.value.Upload
	case SupportThumbnail:
		summary = &c.value.Thumbnail
	default:
		return
	}
	if outcome == SupportOK {
		summary.Successes = min(SupportLimit, summary.Successes+1)
		return
	}
	switch outcome {
	case SupportOffline, SupportTimeout, SupportLimited, SupportReference, SupportRefused:
	default:
		outcome = SupportUnknown
	}
	size := "large"
	switch {
	case bytes <= 0:
		size = "unknown"
	case bytes <= 1<<20:
		size = "small"
	case bytes <= 16<<20:
		size = "medium"
	}
	bucket := "10s_or_more"
	switch {
	case elapsed < 0:
		bucket = "unknown"
	case elapsed < time.Second:
		bucket = "under_1s"
	case elapsed < 10*time.Second:
		bucket = "1s_to_10s"
	}
	summary.Failures = min(SupportLimit, summary.Failures+1)
	summary.Last = &SupportFailure{
		Category: outcome, Elapsed: bucket, Source: size,
		Chat: chat, Bytes: bytes, Error: Redact(errText),
	}
}

func (c *ProfileSupport) Snapshot() SupportSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.value
	if out.Upload.Last != nil {
		last := *out.Upload.Last
		out.Upload.Last = &last
	}
	if out.Thumbnail.Last != nil {
		last := *out.Thumbnail.Last
		out.Thumbnail.Last = &last
	}
	return out
}

func (c *ProfileSupport) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.generation++
	c.value = SupportSnapshot{}
}
