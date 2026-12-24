package store

import (
	"fmt"
	"sync"
	"testing"
)

func checkEditSearch(t *testing.T, st *Store, peer, query, want string) {
	t.Helper()
	hits, err := st.SearchPeer(query, peer, 10)
	if err != nil {
		t.Fatal(err)
	}
	if want == "" {
		if len(hits) != 0 {
			t.Fatalf("search %q returned stale terms: %+v", query, hits)
		}
		return
	}
	if len(hits) != 1 || hits[0].Text != want {
		t.Fatalf("search %q must return one current message, got %+v", query, hits)
	}
}

func TestMessageEditCacheRetainsContentAndIndependentState(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	latest := Message{
		PeerKey: "user:5", MsgID: 44, SenderKey: "user:12", TS: 100, ReplyTo: 17,
		Text: "fresh marigold", EditTS: 150, Entities: "new entities", MediaKind: "video", Noforwards: ProtectionAllowed,
		MediaJSON: "new video", InlineButtons: "new buttons", Reactions: "old reactions",
	}
	putEditFixture(t, st, Message{PeerKey: "user:5", MsgID: 44, SenderKey: "user:12", TS: 100, ReplyTo: 17, Text: "previous wording", Noforwards: ProtectionAllowed})
	putEditFixture(t, st, latest)
	// A second peer may have the same numeric ID and needs its own index.
	putEditFixture(t, st, Message{PeerKey: "channel:5", MsgID: 44, Text: "other bluebell"})
	if kept, err := st.MarkDeleted(latest.PeerKey, latest.MsgID, 160); err != nil || !kept {
		t.Fatalf("keeping recalled message: %v %v", kept, err)
	}
	for _, revision := range []int64{0, 140} {
		stale := Message{
			PeerKey: latest.PeerKey, MsgID: latest.MsgID, SenderKey: "user:35", TS: 90, ReplyTo: 7, Out: true,
			Text: "stale thistle", EditTS: revision, Entities: "old entities", MediaKind: "photo",
			MediaJSON: "old photo", InlineButtons: "old buttons", Reactions: "current reactions",
		}
		putEditFixture(t, st, stale)
		got, err := st.GetMessage(latest.PeerKey, latest.MsgID)
		want := latest
		want.Reactions, want.Deleted, want.DeletedAt = stale.Reactions, true, 160
		// This copy says the message was deleted, and a message the other side
		// took back keeps no older wording: the version recorded while it was
		// live goes with it, and prev_text goes too because it is the same text
		// in a different column.
		want.PrevText, want.PrevTS = "", 0
		want.EditHistory = ""
		if err != nil || got != want {
			t.Fatalf("revision %d changed cached content or state:\ngot  %+v\nwant %+v\nerr %v", revision, got, want, err)
		}
		checkEditSearch(t, st, latest.PeerKey, "marigold", latest.Text)
		checkEditSearch(t, st, latest.PeerKey, "thistle", "")
		checkEditSearch(t, st, "channel:5", "bluebell", "other bluebell")
	}
}

func TestMessageEditCacheAllowsLatestAndEqualSecondUpdates(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	msg := Message{PeerKey: "chat:5", MsgID: 4, Text: "first lupine", EditTS: 120, TTL: 30}
	putEditFixture(t, st, msg)
	// Telegram only supplies seconds. Do not reject an update with the same
	// timestamp or invent a tie-breaker from content/arrival source.
	msg.Text, msg.TTL = "equal foxglove", 0
	putEditFixture(t, st, msg)
	checkEditSearch(t, st, msg.PeerKey, "lupine", "")
	checkEditSearch(t, st, msg.PeerKey, "foxglove", msg.Text)
	msg.Text, msg.EditTS = " ", 140
	putEditFixture(t, st, msg)
	stale := msg
	stale.Text, stale.EditTS = "late bluebell", 135
	putEditFixture(t, st, stale)
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if err != nil || got.Text != msg.Text || got.EditTS != 140 || got.TTL != 30 {
		t.Fatalf("empty caption, edit timestamp or timer changed: %+v, %v", got, err)
	}
	checkEditSearch(t, st, msg.PeerKey, "foxglove", "")
	checkEditSearch(t, st, msg.PeerKey, "bluebell", "")
}

func TestMessageEditCacheRollsBackIfSearchCannotUpdate(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	msg := Message{PeerKey: "user:7", MsgID: 6, Text: "before cassia", EditTS: 101}
	putEditFixture(t, st, msg)
	if _, err := st.db.Exec("DROP TABLE messages_fts"); err != nil {
		t.Fatal(err)
	}
	newer := msg
	newer.Text, newer.EditTS = "after saffron", 102
	if err := st.UpsertMessage(newer); err == nil {
		t.Fatal("upsert succeeded without updating the full-text index")
	}
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if got != msg || err != nil {
		t.Fatalf("unindexed text escaped a failed write: %+v %v", got, err)
	}
}

func TestMessageEditCacheConcurrentRevisionsAndIndexAgree(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	const count = 16
	errs := make(chan error, count)
	var writers sync.WaitGroup
	for rev := range count {
		writers.Add(1)
		go func() {
			defer writers.Done()
			errs <- st.UpsertMessage(Message{
				PeerKey: "user:2", MsgID: 9, EditTS: int64(rev + 1),
				Text: fmt.Sprintf("revision token%03d", rev+1),
			})
		}()
	}
	writers.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("writer failed: %v", err)
		}
	}
	want := fmt.Sprintf("revision token%03d", count)
	got, err := st.GetMessage("user:2", 9)
	if got.Text != want || got.EditTS != count || err != nil {
		t.Fatalf("latest revision lost: %+v %v", got, err)
	}
	checkEditSearch(t, st, "user:2", "revision", want)
	for rev := 1; rev < count; rev++ {
		t.Run(fmt.Sprint(rev), func(t *testing.T) {
			checkEditSearch(t, st, "user:2", fmt.Sprintf("token%03d", rev), "")
		})
	}
}

// Every version a message has had is kept, oldest first, and a newer edit
// appends rather than replaces. This is the whole point of the list: the one
// step the app used to keep was lost the second time a message was edited.
