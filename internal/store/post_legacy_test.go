package store

import (
	"database/sql"
	"testing"
)

// A group row's posting answer used to be false for every megagroup, because
// the old rule asked whether the channel was a broadcast one. Reading that
// false as a denial would take the composer away from a group the account can
// write in, so the first open after this change forgets it - once, and only for
// groups. A broadcast channel's false was a real denial and stays.
func TestOpenForgetsTheUnverifiedGroupPostDenial(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	no := false
	if err := first.UpsertPeer(Peer{Key: "chat:5", Kind: KindChat, ID: 5, Title: "Writable group", Group: true, BroadcastPost: &no}); err != nil {
		t.Fatal(err)
	}
	if err := first.UpsertPeer(Peer{Key: "channel:6", Kind: KindChannel, ID: 6, Title: "Read-only channel", BroadcastPost: &no}); err != nil {
		t.Fatal(err)
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}

	// Put the database back in the state an earlier version left it in: no
	// marker, so the reset has not run for these rows yet.
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM kv WHERE k = ?`, legacyGroupPostKey); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	group, err := reopened.GetPeer("chat:5")
	if err != nil {
		t.Fatal(err)
	}
	if group.BroadcastPost != nil {
		t.Fatalf("a group's unverified denial survived the open as %v, want unknown", *group.BroadcastPost)
	}
	channel, err := reopened.GetPeer("channel:6")
	if err != nil {
		t.Fatal(err)
	}
	if channel.BroadcastPost == nil || *channel.BroadcastPost {
		t.Fatalf("a broadcast channel's real denial became %v, want a known no", channel.BroadcastPost)
	}
	// The reset runs once: a denial recorded after it is the account's own and
	// must survive the next open.
	if err := reopened.UpsertPeer(Peer{Key: "chat:7", Kind: KindChat, ID: 7, Title: "Banned group", Group: true, BroadcastPost: &no}); err != nil {
		t.Fatal(err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = again.Close() })
	banned, err := again.GetPeer("chat:7")
	if err != nil {
		t.Fatal(err)
	}
	if banned.BroadcastPost == nil || *banned.BroadcastPost {
		t.Fatalf("a denial recorded after the reset became %v, want the known no", banned.BroadcastPost)
	}
}
