package tg

import (
	"path/filepath"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestMessagePeerUsesCurrentSelfWithoutCachedDialog(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertPeer(store.Peer{Key: "user:31", ID: 31, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st, self: &Self{ID: 30}}
	self, err := m.messagePeer("user:30")
	if _, ok := self.(*tg.InputPeerSelf); !ok || err != nil {
		t.Fatalf("uncached own chat: peer=%T, err=%v", self, err)
	}
	peer, err := m.messagePeer("user:31")
	if u, ok := peer.(*tg.InputPeerUser); !ok || u.UserID != 31 || u.AccessHash != 17 || err != nil {
		t.Fatalf("another chat incorrectly routed: %#v, %v", peer, err)
	}
	if _, err := m.messagePeer("user:32"); err == nil {
		t.Fatal("an arbitrary uncached chat should not be routed as self")
	}
}
