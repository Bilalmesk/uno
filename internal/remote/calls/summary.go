package calls

import (
	"fmt"

	"github.com/gotd/td/tg"
)

// Summary is the typed, bounded story of one call. It carries counts and fixed
// state names, never an address, a peer, a credential or an error string: the
// caller decides where it lands, and in Uno it lands in the support paste.
type Summary struct {
	Connections    int    `json:"connections"`
	TurnOffered    int    `json:"turn_offered"`
	TurnUsable     int    `json:"turn_usable"`
	Reflectors     int    `json:"reflector"`
	RelayAvailable bool   `json:"relay_available"`
	ICE            string `json:"ice,omitempty"`
	DTLS           string `json:"dtls,omitempty"`
	Stage          string `json:"stage,omitempty"`
}

// The stages a call can stop at, from the request to the media transport.
const (
	StageRequest          = "request"
	StageWaitingForAccept = "waiting_for_accept"
	StageOpenTransport    = "open_transport"
	StageStartTransport   = "start_transport"
	StageDiscarded        = "discarded"
)

// note applies one milestone to the client's summary and hands a copy to the
// caller. Each milestone overwrites its own fields, so a repeated transition
// cannot grow the summary or duplicate a line.
func (c *Client) note(update func(*Summary)) {
	// The callback runs under the lock on purpose. Releasing it first let two
	// milestones in flight publish an older snapshot after a newer one, which
	// is the one ordering a report must never have. The callback only copies
	// fields into the manager's typed summary, so it cannot re-enter here.
	c.sumMu.Lock()
	defer c.sumMu.Unlock()
	update(&c.summary)
	if c.summarize != nil {
		c.summarize(c.summary)
	}
}

// noteOffered records what Telegram put in front of us for this call.
//
// Two different facts live here on purpose. TurnOffered counts the TURN entries
// Telegram issued; TurnUsable counts the ones relayServers would actually
// configure, which needs a port and credentials, because pion refuses the whole
// gatherer without them. The transport is relay-only, so only the usable count
// decides whether a call can start - reporting the offered count as
// availability would say a call is possible and then refuse it.
func (c *Client) noteOffered(conns []tg.PhoneConnectionClass) {
	offered, reflectors := relayEndpoints(conns)
	usable := usableTurn(conns)
	c.note(func(s *Summary) {
		s.Connections = len(conns)
		s.TurnOffered = offered
		s.TurnUsable = usable
		s.Reflectors = reflectors
		s.RelayAvailable = usable > 0
	})
}

// RelayCounts returns the confirmed offer even when ICE gathering later fails.
// Configurable entries need not produce working relay candidates.
func (c *Client) RelayCounts() (offered, usable, reflectors int) {
	c.sumMu.Lock()
	defer c.sumMu.Unlock()
	return c.summary.TurnOffered, c.summary.TurnUsable, c.summary.Reflectors
}

// offeredLine renders the same counts for a log line, so the Debug output and
// the support paste cannot drift apart.
func offeredLine(conns []tg.PhoneConnectionClass) string {
	offered, reflectors := relayEndpoints(conns)
	usable := usableTurn(conns)
	return fmt.Sprintf("connections=%d turn_offered=%d turn_usable=%d reflector=%d relay_available=%t policy=relay-only",
		len(conns), offered, usable, reflectors, usable > 0)
}

// usableTurn counts the TURN entries relayServers would configure. It mirrors
// that function's rule rather than calling it, because relayServers expands a
// host into URLs and the count here is of entries.
func usableTurn(conns []tg.PhoneConnectionClass) int {
	n := 0
	for _, conn := range conns {
		if w, ok := conn.(*tg.PhoneConnectionWebrtc); ok && usableRelay(w) {
			n++
		}
	}
	return n
}

// advanceICE keeps the furthest state a transport reached. The callback can
// fire more than once, and a late failure must not erase a connection that
// already happened - the same rule for DTLS.
func advanceICE(current, next string) string {
	switch next {
	case "completed":
		return next
	case "connected":
		if current == "completed" {
			return current
		}
		return next
	case "failed", "closed":
		if current == "connected" || current == "completed" {
			return current
		}
		return next
	}
	return current
}

func advanceDTLS(current, next string) string {
	switch next {
	case "connected":
		return next
	case "failed", "closed":
		if current == "connected" {
			return current
		}
		return next
	}
	return current
}
