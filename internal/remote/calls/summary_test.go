package calls

import (
	"strings"
	"sync"
	"testing"

	"github.com/gotd/td/tg"
)

func TestOfferedLineNamesAMissingRelay(t *testing.T) {
	noRelay := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Stun: true, IP: "1.2.3.4", Port: 3478},
		&tg.PhoneConnection{IP: "5.6.7.8", Port: 443, PeerTag: []byte{1, 2, 3, 4}},
	}
	got := offeredLine(noRelay)
	want := "connections=2 turn_offered=0 turn_usable=0 reflector=1 relay_available=false policy=relay-only"
	if got != want {
		t.Fatalf("offeredLine = %q, want %q", got, want)
	}
	if strings.Contains(got, "1.2.3.4") || strings.Contains(got, "5.6.7.8") {
		t.Fatalf("offeredLine leaked an address: %q", got)
	}
}

// The discriminator for the two counts: Telegram can offer a TURN entry that
// relayServers will refuse, because pion rejects the gatherer without
// credentials. Offered is not usable, and only usable decides whether a call
// can start.
func TestOfferedLineSeparatesOfferedFromUsableRelay(t *testing.T) {
	credentialless := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478},
	}
	if len(relayServers(credentialless)) != 0 {
		t.Fatalf("relayServers accepted an entry it is meant to reject; the fixture no longer proves the point")
	}
	c := &Client{}
	c.noteOffered(credentialless)
	if c.summary.TurnOffered != 1 || c.summary.TurnUsable != 0 || c.summary.RelayAvailable {
		t.Fatalf("summary = %+v, want an offered TURN entry with no credentials to read as unusable", c.summary)
	}

	usable := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478, Username: "u", Password: "p"},
	}
	c = &Client{}
	c.noteOffered(usable)
	if offered, configured, reflectors := c.RelayCounts(); offered != c.summary.TurnOffered || configured != 1 || reflectors != c.summary.Reflectors {
		t.Fatalf("wrong refusal counts %d %d %d", offered, configured, reflectors)
	}
	if c.summary.TurnUsable != 1 || !c.summary.RelayAvailable {
		t.Fatalf("summary = %+v, want a credentialed TURN entry to read as usable", c.summary)
	}
	if got := offeredLine(usable); strings.Contains(got, "9.9.9.9") || strings.Contains(got, "u:p") {
		t.Fatalf("offeredLine leaked an address or credential: %q", got)
	}
}

// The callback fires more than once, and a late failure must not erase a
// connection that already happened. Completed is the state that matters and it
// used to be dropped entirely.
func TestAdvanceKeepsTheFurthestStateOnce(t *testing.T) {
	ice := advanceICE("", "connected")
	if ice != "connected" {
		t.Fatalf("ICE = %q, want connected", ice)
	}
	if ice = advanceICE(ice, "completed"); ice != "completed" {
		t.Fatalf("ICE = %q, want completed", ice)
	}
	if ice = advanceICE(ice, "failed"); ice != "completed" {
		t.Fatalf("ICE = %q, a failure after a connection must not overwrite it", ice)
	}
	if got := advanceICE("", "failed"); got != "failed" {
		t.Fatalf("ICE = %q, want failed when nothing connected", got)
	}
	if dtls := advanceDTLS(advanceDTLS("", "connected"), "failed"); dtls != "connected" {
		t.Fatalf("DTLS = %q, a failure after a connection must not overwrite it", dtls)
	}
}

// The summary is what leaves the machine in a support paste, so it is counts
// and closed state names: the milestone calls must never carry an address or a
// credential into it.
func TestNoteEmitsABoundedSummaryWithoutAddresses(t *testing.T) {
	var seen []Summary
	c := &Client{summarize: func(s Summary) { seen = append(seen, s) }}
	c.noteOffered([]tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "203.0.113.9", Port: 3478, Username: "user", Password: "secret"},
	})
	c.note(func(s *Summary) { s.Stage = StageOpenTransport })
	if len(seen) != 2 {
		t.Fatalf("emitted %d summaries, want one per milestone", len(seen))
	}
	last := seen[len(seen)-1]
	if last.TurnUsable != 1 || !last.RelayAvailable || last.Stage != StageOpenTransport {
		t.Fatalf("summary = %+v, want the offered counts and the stage", last)
	}
	flat := last.ICE + last.DTLS + last.Stage
	for _, leak := range []string{"203.0.113.9", "user", "secret", "3478"} {
		if strings.Contains(flat, leak) {
			t.Fatalf("summary carried %q: %+v", leak, last)
		}
	}
}

// One admission rule, two uses: a TURN entry with credentials and a port but no
// host produces no URL, so it is not usable and must not be counted as such.
func TestUsableTurnNeedsAHostNotJustCredentials(t *testing.T) {
	noHost := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, Port: 3478, Username: "u", Password: "p"},
	}
	if got := usableTurn(noHost); got != 0 {
		t.Fatalf("usableTurn = %d, want 0 for an entry with no host", got)
	}
	if len(relayServers(noHost)) != 0 {
		t.Fatalf("relayServers configured an entry with no host; the two rules disagree")
	}
	withHost := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478, Username: "u", Password: "p"},
	}
	if usableTurn(withHost) != 1 || len(relayServers(withHost)) != 1 {
		t.Fatalf("usableTurn = %d, servers = %d, want 1 and 1", usableTurn(withHost), len(relayServers(withHost)))
	}
}

// Milestones can arrive from the ICE and DTLS callbacks at the same time. The
// published summary must never go backwards, so the last thing published is the
// last state the client holds.
func TestOverlappingMilestonesPublishInOrder(t *testing.T) {
	var mu sync.Mutex
	var published []Summary
	c := &Client{summarize: func(s Summary) {
		mu.Lock()
		published = append(published, s)
		mu.Unlock()
	}}
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); c.note(func(s *Summary) { s.ICE = advanceICE(s.ICE, "connected") }) }()
		go func() { defer wg.Done(); c.note(func(s *Summary) { s.DTLS = advanceDTLS(s.DTLS, "connected") }) }()
	}
	wg.Wait()
	if len(published) != 100 {
		t.Fatalf("published %d summaries, want one per milestone", len(published))
	}
	c.sumMu.Lock()
	final := c.summary
	c.sumMu.Unlock()
	last := published[len(published)-1]
	if last != final {
		t.Fatalf("last published %+v, client holds %+v: an older snapshot overtook a newer one", last, final)
	}
}
