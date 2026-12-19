package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

// An attachment sent with the composer's silent mode on has to go out silent,
// and one sent with it off has to stay ordinary. Nothing else asserted this:
// the line could be deleted and every harness row would still pass, because
// the page only checks what it puts in the upload form.
func TestSendMediaRequestCarriesSilentOnlyWhenAsked(t *testing.T) {
	peer := &tg.InputPeerUser{UserID: 1, AccessHash: 2}
	media := &tg.InputMediaUploadedPhoto{File: &tg.InputFile{ID: 3, Parts: 1, Name: "photo.jpg"}}

	quiet := sendMediaRequest(peer, media, "caption", 77, true)
	if !quiet.Silent {
		t.Fatal("a silent attachment must set the silent flag on the request")
	}
	ordinary := sendMediaRequest(peer, media, "caption", 77, false)
	if ordinary.Silent {
		t.Fatal("an ordinary attachment must not set the silent flag")
	}
	// The flag must not disturb what the message actually is.
	if ordinary.Peer != peer || ordinary.Media != media || ordinary.Message != "caption" || ordinary.RandomID != 77 {
		t.Fatalf("the flag changed the request itself: %+v", ordinary)
	}
	// A caption-less attachment is normal and must stay silent when asked.
	bare := sendMediaRequest(peer, media, "", 78, true)
	if !bare.Silent || bare.Message != "" {
		t.Fatalf("a silent attachment with no caption: silent=%v caption=%q", bare.Silent, bare.Message)
	}
}
