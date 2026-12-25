package calls

import (
	"testing"

	pion "github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

func TestProofRelayRelatedAddressPrivacy(t *testing.T) {
	for _, tc := range []struct {
		name, relay, related, zero string
	}{
		{"IPv4", "192.0.2.33", "198.51.100.71", "0.0.0.0"},
		{"IPv6", "2001:db8:1::33", "2001:db8:2::71", "::"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := NewClient(nil, Options{}).newCallConn(true)
			var messages [][]byte
			conn.emit = func(payload []byte) { messages = append(messages, append([]byte(nil), payload...)) }
			candidate := &webrtc.ICECandidate{
				Foundation: "123", Component: 1, Priority: 1112345,
				Address: tc.relay, Port: 5000, Protocol: webrtc.ICEProtocolUDP,
				Typ: webrtc.ICECandidateTypeRelay, RelatedAddress: tc.related, RelatedPort: 45678,
			}
			conn.sendCandidate(candidate)
			if len(messages) != 1 || conn.relayCandidates != 1 {
				t.Fatalf("emitted %d messages, counted %d candidates", len(messages), conn.relayCandidates)
			}
			var msg candidatesMessage
			if err := jsonUnmarshal(messages[0], &msg); err != nil || msg.Type != typeCandidates || len(msg.Candidates) != 1 {
				t.Fatalf("invalid candidates message: %s (%v)", messages[0], err)
			}
			line := msg.Candidates[0].SdpString
			parsed, err := pion.UnmarshalCandidate(line)
			if err != nil {
				t.Fatalf("parse emitted candidate %q: %v", line, err)
			}
			if parsed.Address() != tc.relay || parsed.Port() != 5000 || parsed.Type() != pion.CandidateTypeRelay ||
				parsed.Foundation() != "123" || parsed.Component() != 1 || parsed.Priority() != 1112345 ||
				parsed.NetworkType().NetworkShort() != "udp" {
				t.Fatalf("relay endpoint or ICE metadata changed: %q", line)
			}
			if candidate.RelatedAddress != tc.related || candidate.RelatedPort != 45678 {
				t.Fatal("local candidate was mutated")
			}
			related := parsed.RelatedAddress()
			if related == nil || related.Address != tc.zero || related.Port != 9 {
				t.Fatalf("UNREDACTED_RELATED_ADDRESS_%s: wire=%q; want raddr %s rport 9", tc.name, line, tc.zero)
			}
			t.Logf("redacted %s candidate: %s", tc.name, line)
		})
	}
}
