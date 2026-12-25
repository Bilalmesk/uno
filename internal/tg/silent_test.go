package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

// A silent message is the whole feature, and it is decided here: the request
// that goes on the wire carries the flag only when the send asked for it. A
// default that leaked on would make every later message silent, and one that
// never set would make the composer's mode do nothing.
func TestSendTextRequestCarriesSilentOnlyWhenAsked(t *testing.T) {
	peer := &tg.InputPeerUser{UserID: 1, AccessHash: 2}
	quiet := sendTextRequest(peer, "hello", 0, 99, true, nil, 0)
	if !quiet.Silent {
		t.Fatal("a silent send must set the silent flag on the request")
	}
	ordinary := sendTextRequest(peer, "hello", 0, 99, false, nil, 0)
	if ordinary.Silent {
		t.Fatal("an ordinary send must not set the silent flag")
	}
	// The flag is independent of the reply: a silent reply is still a reply,
	// and a reply must not become silent by being a reply.
	reply := sendTextRequest(peer, "hello", 7, 99, false, nil, 0)
	if reply.Silent {
		t.Fatal("a reply must not be silent unless it was asked to be")
	}
	if reply.ReplyTo == nil {
		t.Fatal("a reply must carry its reply target")
	}
	quietReply := sendTextRequest(peer, "hello", 7, 99, true, nil, 0)
	if !quietReply.Silent || quietReply.ReplyTo == nil {
		t.Fatal("a silent reply must be both silent and a reply")
	}
	// The rest of the request is untouched by the flag.
	if ordinary.Peer != peer || ordinary.Message != "hello" || ordinary.RandomID != 99 {
		t.Fatalf("the flag changed the request itself: %+v", ordinary)
	}
}
