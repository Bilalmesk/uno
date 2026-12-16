package store

import (
	"path/filepath"
	"testing"
)

func photoStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

// Telegram sends UserEmpty and ChannelForbidden objects, which carry no photo,
// for people and channels it is only naming. Those must not wipe an avatar that
// is still right.
func TestAnUpdateWithoutAPhotoKeepsTheCachedOne(t *testing.T) {
	st := photoStore(t)
	if err := st.UpsertPeer(Peer{Key: "channel:9", Kind: KindChannel, ID: 9, Title: "Chan", PhotoID: 777, PhotoDC: 2}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "channel:9", Kind: KindChannel, ID: 9, Title: "Chan"}); err != nil {
		t.Fatal(err)
	}
	p, err := st.GetPeer("channel:9")
	if err != nil {
		t.Fatal(err)
	}
	if p.PhotoID != 777 || p.PhotoDC != 2 {
		t.Fatalf("photo after an update that carries none: id=%d dc=%d; want 777 and 2", p.PhotoID, p.PhotoDC)
	}
}

// The fix must not freeze an avatar either: a new photo still replaces the old.
func TestAnUpdateWithAPhotoReplacesTheCachedOne(t *testing.T) {
	st := photoStore(t)
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, PhotoID: 111, PhotoDC: 1}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, PhotoID: 222, PhotoDC: 3}); err != nil {
		t.Fatal(err)
	}
	p, err := st.GetPeer("user:4")
	if err != nil {
		t.Fatal(err)
	}
	if p.PhotoID != 222 || p.PhotoDC != 3 {
		t.Fatalf("photo after an update with a new one: id=%d dc=%d; want 222 and 3", p.PhotoID, p.PhotoDC)
	}
}

// A deleted account is not allowed to keep an identifying field: the store's
// own deleted-identity guard scrubs the name, username and phone, so the photo
// has to go with them even though the update that deletes the peer carries none.
func TestAnUpdateThatDeletesAPeerDropsItsPhoto(t *testing.T) {
	st := photoStore(t)
	if err := st.UpsertPeer(Peer{Key: "user:9", Kind: KindUser, ID: 9, Title: "Named", PhotoID: 17, PhotoDC: 0}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "user:9", Kind: KindUser, ID: 9, Title: "Deleted Account", Deleted: true}); err != nil {
		t.Fatal(err)
	}
	p, err := st.GetPeer("user:9")
	if err != nil {
		t.Fatal(err)
	}
	if p.PhotoID != 0 || p.PhotoDC != 0 {
		t.Fatalf("a deleted account kept its photo: id=%d dc=%d; want 0 and 0", p.PhotoID, p.PhotoDC)
	}
}
