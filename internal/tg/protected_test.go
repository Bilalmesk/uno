package tg

import (
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

// Telegram's no-forward flag on a message has to reach the cache, because the
// interface withholds Copy text and Copy image for a protected message and
// nothing else in the page knows it.
func TestMessageForCacheCarriesTelegramProtection(t *testing.T) {
	m := &Manager{}
	for _, protected := range []bool{false, true} {
		got := m.messageForCache("channel:9", &wire.Message{ID: 41, Date: 100, Message: "text", Noforwards: protected})
		want := store.ProtectionAllowed
		if protected {
			want = store.ProtectionProtected
		}
		if got.Noforwards != want {
			t.Fatalf("cached protection is %v, want %v", got.Noforwards, want)
		}
	}
}

// The page names the picture it is showing, and an answer about a different one
// is not an answer about that picture. The stamp is the same one the store puts
// on a cached row, so a message whose media was replaced cannot be authorised
// by an answer that arrived after the replacement.
func TestProtectionAnswerBelongsToTheRevisionItWasAskedAbout(t *testing.T) {
	photo := func(id int64) *wire.Message {
		return &wire.Message{ID: 41, Date: 100, PeerID: &wire.PeerChannel{ChannelID: 9},
			Media: &wire.MessageMediaPhoto{Photo: &wire.Photo{ID: id, AccessHash: 1, DCID: 2,
				Sizes: []wire.PhotoSizeClass{&wire.PhotoSize{Type: "m", W: 320, H: 200, Size: 8000}}}}}
	}
	current := messageRevision(photo(111))
	if current == "" {
		t.Fatal("a photo with sizes has no revision stamp")
	}
	if other := messageRevision(photo(222)); other == current {
		t.Fatalf("a different photo has the same stamp %q", other)
	}
	if state, ok := answerFor(photo(111), "channel:9", current); !ok || state != store.ProtectionAllowed {
		t.Fatalf("the message the page is showing answered %v %v, want allowed", state, ok)
	}
	if state, ok := answerFor(photo(222), "channel:9", current); ok || state != store.ProtectionUnknown {
		t.Fatalf("a replaced picture answered %v %v, want unknown and withheld", state, ok)
	}
	if _, ok := answerFor(photo(111), "channel:10", current); ok {
		t.Fatal("an answer about another chat was accepted")
	}
	protected := photo(111)
	protected.Noforwards = true
	if state, ok := answerFor(protected, "channel:9", current); !ok || state != store.ProtectionProtected {
		t.Fatalf("a protected message answered %v %v, want protected", state, ok)
	}
}
