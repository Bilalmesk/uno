package store

import (
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
)

// A legacy group row reaches the page as an absence, not as a denial.
//
// The posting answer used to be computed for broadcast channels only, so every
// megagroup was stored as false without anyone having asked about it. The page
// hides the composer when peer.broadcast_post is exactly false, so that stored
// false would take the field away from a group the account can write in, before
// any fresh channel object answers for itself. Open() clears it once, marked in
// kv, and this is the half of that contract the store owns: a reset group row
// must serialize with no broadcast_post field at all, and a broadcast channel's
// real denial must serialize as false.
//
// What this does not prove: that the page reads the payload that way. That is
// test/ui/channel-composer.js, which drives the page with an unknown peer, a
// denied channel and a writable group. The link between them is the API handing
// the peers out as map[string]store.Peer with no transformation, and that map
// assignment is the one thing nobody exercises - so read the three together,
// never this one on its own as an end-to-end proof.
//
// The reset runs once per database, so the second half of the test reopens the
// same file in the same process: a reset that runs twice would quietly undo a
// denial recorded after the first open.
func TestLegacyGroupReachesTheWireWithoutAnAnswer(t *testing.T) {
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

	// Put the file back the way an older version left it: no marker, so the
	// one-time reset has not run for these rows yet.
	raw, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`DELETE FROM kv WHERE k = ?`, legacyGroupPostKey); err != nil {
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	// The first open after the upgrade is where the reset happens.
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	assertWire(t, reopened)
	// A denial recorded now is the account's own, and must survive the next open.
	if err := reopened.UpsertPeer(Peer{Key: "chat:7", Kind: KindChat, ID: 7, Title: "Banned group", Group: true, BroadcastPost: &no}); err != nil {
		t.Fatal(err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}

	// The second open in the same process proves the reset does not run again.
	again, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = again.Close() })
	assertWire(t, again)
	banned, err := again.GetPeer("chat:7")
	if err != nil {
		t.Fatal(err)
	}
	if banned.BroadcastPost == nil || *banned.BroadcastPost {
		t.Fatalf("a denial recorded after the reset became %v on the second open, want the known no", banned.BroadcastPost)
	}
}

// assertWire marshals the two fixed rows and checks what the page would see.
func assertWire(t *testing.T, s *Store) {
	t.Helper()
	group, err := s.GetPeer("chat:5")
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(group)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "broadcast_post") {
		t.Fatalf("a group with no verified answer still sends one: %s", b)
	}
	channel, err := s.GetPeer("channel:6")
	if err != nil {
		t.Fatal(err)
	}
	cb, err := json.Marshal(channel)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(cb), `"broadcast_post":false`) {
		t.Fatalf("a broadcast channel's real denial is not on the wire as false: %s", cb)
	}
}
