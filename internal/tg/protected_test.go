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
