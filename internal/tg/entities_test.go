package tg

import (
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Real dialogs responses contain users with no username, no phone, no photo and
// deleted accounts, plus chats and channels. One of those took the core down
// once; this is the fixture that keeps it down.
func TestPeerFromUserHandlesMissingFields(t *testing.T) {
	if _, ok := peerFromUser(nil); ok {
		t.Fatal("a nil user must be skipped, not mapped")
	}
	p, ok := peerFromUser(&tg.User{ID: 7, Min: true})
	if !ok {
		t.Fatal("a user with no username, phone or photo is still a peer")
	}
	if p.Title != "User 7" {
		t.Fatalf("title = %q, want User 7", p.Title)
	}
	if p.PhotoID != 0 || p.AccessHash != 0 {
		t.Fatalf("photo = %d, access hash = %d, want zero", p.PhotoID, p.AccessHash)
	}
}

func TestAbsorbEntitiesSkipsWhatItCannotMap(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	m := &Manager{st: st, hub: NewHub()}
	m.absorbEntities(
		[]tg.UserClass{
			nil,             // nothing at all
			(*tg.User)(nil), // a typed nil
			&tg.User{ID: 1, FirstName: "A"},
			&tg.User{ID: 2, Deleted: true},
		},
		[]tg.ChatClass{
			nil,
			&tg.Chat{ID: 3, Title: "A group"},
			&tg.Channel{ID: 4, Title: "A channel"},
		},
	)
	if m.skippedEntities != 3 {
		t.Fatalf("skipped = %d, want 3 (nil, typed nil, nil chat)", m.skippedEntities)
	}
	for _, key := range []string{"user:1", "user:2", "chat:3", "channel:4"} {
		if _, err := st.GetPeer(key); err != nil {
			t.Fatalf("%s should have been cached: %v", key, err)
		}
	}
}
