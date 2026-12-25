package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestBroadcastPostPersistsKnownState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uno.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	peer := Peer{Key: "channel:9", Kind: KindChannel, ID: 9, Title: "DUMMY"}
	allow, deny := true, false
	assert := func(want string) {
		t.Helper()
		p, err := st.GetPeer(peer.Key)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := st.PeersByKeys(context.Background(), []string{peer.Key})
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range []Peer{p, rows[peer.Key]} {
			raw, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(raw, &fields); err != nil {
				t.Fatal(err)
			}
			if got := string(fields["broadcast_post"]); got != want {
				t.Fatalf("BROADCAST_CACHE got=%q want=%q", got, want)
			}
		}
	}
	set := func(v *bool) {
		t.Helper()
		peer.BroadcastPost = v
		if err := st.UpsertPeer(peer); err != nil {
			t.Fatal(err)
		}
	}
	set(nil)
	assert("")
	set(&allow)
	assert("true")
	set(nil)
	assert("true")
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	st = reopened
	assert("true")
	set(&deny)
	assert("false")
	set(nil)
	assert("false")
	t.Log("BROADCAST_CACHE unknown grant partial restart revoke partial passed")
	other := photoStore(t)
	if err := other.UpsertPeer(Peer{Key: peer.Key, Kind: KindChannel, ID: 9}); err != nil {
		t.Fatal(err)
	}
	p, err := other.GetPeer(peer.Key)
	if err != nil || p.BroadcastPost != nil {
		t.Fatalf("other account inherited right: %v %v", p.BroadcastPost, err)
	}
	if err := st.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	set(nil)
	assert("")
	t.Log("BROADCAST_CACHE account isolation and wipe passed")
}

func TestBroadcastPostMigratesUnknown(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "channel:9", Kind: KindChannel, ID: 9, Creator: true}); err != nil {
		_ = st.Close()
		t.Fatal(err)
	}
	if _, err := st.db.Exec("ALTER TABLE peers DROP COLUMN broadcast_post"); err != nil {
		_ = st.Close()
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	p, err := st.GetPeer("channel:9")
	if err != nil || !p.Creator || p.BroadcastPost != nil {
		t.Fatalf("old row must retain creator but posting capability remains unknown: %+v %v", p, err)
	}
	t.Log("BROADCAST_CACHE legacy row unknown")
}
