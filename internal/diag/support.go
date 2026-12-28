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
	// A refusal Telegram named gets its code and exact name next to the text,
	// not instead of it. The pair is machine-readable, so a known refusal can
	// be counted without parsing prose; the text stays because a failure the
	// allowlist does not name still has to say what it was. Both fields are
	// allowlisted here, so neither can carry server text or an argument.
	RPCCode int    `json:"rpc_code,omitempty"`
	RPCName string `json:"rpc_name,omitempty"`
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

func (c *ProfileSupport) Record(generation uint64, op SupportOperation, outcome SupportOutcome, chat string, bytes int64, elapsed time.Duration, errText string, rpcCode int, rpcName string) {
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
	rpcCode, rpcName = supportRPC(rpcCode, rpcName)
	summary.Failures = min(SupportLimit, summary.Failures+1)
	summary.Last = &SupportFailure{
		Category: outcome, Elapsed: bucket, Source: size,
		Chat: chat, Bytes: bytes, Error: Redact(errText),
		RPCCode: rpcCode, RPCName: rpcName,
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

// supportRPC keeps a refusal only when both halves are on the allowlist: one of
// Telegram's error codes and an exact name from api/errors, api/files,
// upload.getFile or messages.sendMedia. gotd derives Type from the server's
// text, so Type on its own is not an allowlist, and Argument is never kept.
func supportRPC(code int, name string) (int, string) {
	switch code {
	case 303, 400, 401, 403, 404, 406, 420, 500:
	default:
		return 0, ""
	}
	switch name {
	case "FILE_PART_INVALID", "FILE_PARTS_INVALID", "FILE_PART_LENGTH_INVALID", "FILE_PART_MISSING",
		"FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID", "FILE_ID_INVALID", "MEDIA_INVALID",
		"PHOTO_INVALID_DIMENSIONS", "CHAT_WRITE_FORBIDDEN", "PEER_ID_INVALID", "OFFSET_INVALID",
		"LIMIT_INVALID", "LOCATION_INVALID", "FLOOD_WAIT", "FLOOD_PREMIUM_WAIT", "SLOWMODE_WAIT":
		return code, name
	default:
		return code, ""
	}
}

// CallSnapshot is the story of the last call on one manager: what Telegram
// offered, whether a relay was usable, how far the transport got and where it
// stopped. Counts and fixed state names only. No address, peer, credential or
// error text travels here, because this is the one part of the app whose state
// leaves the machine in a support paste.
type CallSnapshot struct {
	Connections    int    `json:"connections"`
	TurnOffered    int    `json:"turn_offered"`
	TurnUsable     int    `json:"turn_usable"`
	Reflectors     int    `json:"reflector"`
	RelayAvailable bool   `json:"relay_available"`
	ICE            string `json:"ice,omitempty"`
	DTLS           string `json:"dtls,omitempty"`
	Stage          string `json:"stage,omitempty"`
}

// CallSupport is owned by one manager and guarded by the same generation rule
// as the upload summaries: a call that finishes after a new authorization
// records nothing, so the report always describes the session a person is in.
// It holds one call, overwritten in place, so it cannot grow.
type CallSupport struct {
	mu         sync.Mutex
	generation uint64
	value      CallSnapshot
}

func (c *CallSupport) Generation() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.generation
}

func (c *CallSupport) Record(generation uint64, value CallSnapshot) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if generation != c.generation {
		return // A former authorization finished this call late.
	}
	c.value = callSnapshotBounds(value)
}

func (c *CallSupport) Snapshot() CallSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.value
}

func (c *CallSupport) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.generation++
	c.value = CallSnapshot{}
}

// callSnapshotBounds keeps the report to facts the code can stand behind: counts
// inside a range one call can produce, and state names from a closed set. An
// unknown name becomes "other" rather than travelling as free text.
func callSnapshotBounds(v CallSnapshot) CallSnapshot {
	v.Connections = boundCount(v.Connections)
	v.TurnOffered = boundCount(v.TurnOffered)
	v.TurnUsable = boundCount(v.TurnUsable)
	v.Reflectors = boundCount(v.Reflectors)
	v.RelayAvailable = v.RelayAvailable && v.TurnUsable > 0
	v.ICE = callState(v.ICE, "checking", "connected", "completed", "failed", "closed")
	v.DTLS = callState(v.DTLS, "connecting", "connected", "failed", "closed")
	v.Stage = callState(v.Stage, "request", "waiting_for_accept", "open_transport", "start_transport", "connected", "discarded")
	return v
}

func boundCount(n int) int {
	switch {
	case n <= 0:
		return 0
	case n > 64:
		return 64
	}
	return n
}

func callState(value string, allowed ...string) string {
	if value == "" {
		return ""
	}
	for _, a := range allowed {
		if value == a {
			return value
		}
	}
	return "other"
}
