package calls

import (
	"reflect"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/pion/webrtc/v4"
)

// Exercise the exact options passed to NewICEGatherer, without the existing
// virtual-network test shortcut that always clears the server list.
func TestPublicSTUNOptOut(t *testing.T) {
	for _, tc := range []struct {
		name  string
		conns []tg.PhoneConnectionClass
		want  []webrtc.ICEServer
	}{
		{name: "empty"},
		{name: "unsupported reflector", conns: []tg.PhoneConnectionClass{&tg.PhoneConnection{}}},
		{name: "TURN only", conns: []tg.PhoneConnectionClass{&tg.PhoneConnectionWebrtc{
			Turn: true, IP: "192.0.2.10", Port: 3478, Username: "fixture", Password: "secret",
		}}, want: []webrtc.ICEServer{{URLs: []string{"turn:192.0.2.10:3478?transport=udp"}, Username: "fixture", Credential: "secret"}}},
		{name: "STUN IPv4 and IPv6", conns: []tg.PhoneConnectionClass{&tg.PhoneConnectionWebrtc{
			Stun: true, IP: "192.0.2.10", Ipv6: "2001:db8::10", Port: 3478,
		}}, want: []webrtc.ICEServer{{URLs: []string{"stun:192.0.2.10:3478"}}, {URLs: []string{"stun:[2001:db8::10]:3478"}}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := NewClient(nil, Options{DisablePublicSTUN: true})
			conn := client.newCallConn(true)
			if conn.net != nil {
				t.Fatal("must exercise production network configuration")
			}
			got := conn.iceGatherOptions(tc.conns).ICEServers
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("opt-out servers = %#v; want %#v", got, tc.want)
			}
			// Compatibility for other gotd callers who do not opt out.
			defaults := NewClient(nil, Options{}).newCallConn(true).iceGatherOptions(tc.conns).ICEServers
			wantDefault := append(append([]webrtc.ICEServer(nil), tc.want...),
				webrtc.ICEServer{URLs: []string{"stun:stun.l.google.com:19302"}},
				webrtc.ICEServer{URLs: []string{"stun:stun1.l.google.com:19302"}})
			if !reflect.DeepEqual(defaults, wantDefault) {
				t.Fatalf("default servers = %#v; want %#v", defaults, wantDefault)
			}
		})
	}
}
