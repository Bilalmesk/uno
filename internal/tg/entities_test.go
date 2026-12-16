package tg

import (
	"errors"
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

func TestDeletedUserUsesOnlyThePositiveTelegramFlag(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, hub: NewHub()}
	dispatcher := tg.NewUpdateDispatcher()
	dispatcher.OnUser(m.onUserInfo)
	m.dispatcher = &dispatcher
	events, cancel := m.hub.Subscribe()
	defer cancel()

	active := &tg.User{ID: 9, FirstName: "Synthetic Before", Phone: "fixture_phone", Username: "fixture_name",
		Photo: &tg.UserProfilePhoto{PhotoID: 7, DCID: 2}}
	m.absorbEntities([]tg.UserClass{active, &tg.UserEmpty{ID: 10}, &tg.User{ID: 11, Min: true}}, nil)
	m.absorbEntities([]tg.UserClass{&tg.UserEmpty{ID: 9}}, nil)
	if p, err := st.GetPeer("user:9"); err != nil || p.Title != "Synthetic Before" || p.PhotoID != 7 {
		t.Fatalf("an empty update overwrote an existing active identity: %+v %v", p, err)
	}
	for _, key := range []string{"user:9", "user:10", "user:11"} {
		if p, err := st.GetPeer(key); err != nil || p.Deleted {
			t.Fatalf("no explicit deletion for %s: %+v %v", key, p, err)
		}
	}

	if err := m.handleRawUpdates(t.Context(), &tg.Updates{
		Users:   []tg.UserClass{&tg.User{ID: 9, Deleted: true, FirstName: "Synthetic Before"}},
		Updates: []tg.UpdateClass{&tg.UpdateUser{UserID: 9}},
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-events:
		payload, ok := event.Data.(map[string]string)
		if event.Type != "peer_deleted" || !ok || payload["peer_key"] != "user:9" {
			t.Fatalf("expected scoped, label-free event, got %+v", event)
		}
	default:
		t.Fatal("missing deletion event for an explicit updated user")
	}
	m.absorbEntities([]tg.UserClass{&tg.UserEmpty{ID: 9}, &tg.User{ID: 9, Min: true, FirstName: "Synthetic Later"}}, nil)
	p, err := st.GetPeer("user:9")
	if err != nil || !p.Deleted || p.Title != store.DeletedAccountTitle || p.Phone != "" || p.Username != "" || p.PhotoID != 0 {
		t.Fatalf("empty/min records restored the retired account: %+v %v", p, err)
	}
	if _, err := m.AvatarFile(t.Context(), "user:9", false); !errors.Is(err, ErrNoProfilePhoto) {
		t.Fatalf("deleted identity must not serve the old profile photo, got %v", err)
	}
	if err := m.handleRawUpdates(t.Context(), &tg.Updates{
		Updates: []tg.UpdateClass{&tg.UpdateUser{UserID: 10}},
	}); err != nil {
		t.Fatal(err)
	}
	if p, err := st.GetPeer("user:10"); err != nil || p.Deleted {
		t.Fatalf("an update without its user must not imply deletion: %+v %v", p, err)
	}
}
