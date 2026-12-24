package store

import (
	"context"
	"testing"
)

// A hidden message is one this device keeps but does not show. The row stays,
// the flag survives the next page of the same message, the search index and the
// chat list both stop offering it, and unhiding puts it back.
func TestHiddenMessageStaysInTheCacheAndOutOfSight(t *testing.T) {
	st, err := Open(t.TempDir() + "/hide.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	peer := "channel:7"
	if err := st.UpsertDialog(Dialog{PeerKey: peer, TopMessage: 2}); err != nil {
		t.Fatal(err)
	}
	for _, m := range []Message{
		{PeerKey: peer, MsgID: 1, SenderKey: peer, TS: 100, Text: "an old line"},
		{PeerKey: peer, MsgID: 2, SenderKey: peer, TS: 200, Text: "the newest line"},
	} {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	found, err := st.HideMessage(peer, 2, true)
	if err != nil || !found {
		t.Fatalf("hiding the newest message: found=%v err=%v", found, err)
	}
	if n, err := st.HiddenCount(peer); err != nil || n != 1 {
		t.Fatalf("hidden count: %d err=%v", n, err)
	}

	// The message is still in the cache, flagged, and the page still carries it:
	// the interface decides what to draw, the core does not decide for it.
	msgs, err := st.Messages(peer, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 2 || !msgs[1].Hidden || msgs[0].Hidden {
		t.Fatalf("the page carries the flag on the hidden message alone: %+v", msgs)
	}

	// Telegram sends the message again - an edit, a refetch - and the choice
	// survives it, because the upsert does not carry the column.
	if err := st.UpsertMessage(Message{PeerKey: peer, MsgID: 2, SenderKey: peer, TS: 200, Text: "the newest line, edited"}); err != nil {
		t.Fatal(err)
	}
	msgs, err = st.Messages(peer, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if !msgs[1].Hidden {
		t.Fatalf("an upsert cleared the hide: %+v", msgs[1])
	}

	// A hidden message is not a search result and not the chat's preview.
	hits, err := st.Search("newest", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 0 {
		t.Fatalf("search offered a hidden message: %+v", hits)
	}
	_, previews, err := st.DialogPreviews(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if previews[peer] == nil || previews[peer].MsgID != 1 {
		t.Fatalf("the chat list preview should fall back to the message above: %+v", previews[peer])
	}

	// Unhiding is the same call the other way, and it is durable too.
	if found, err := st.HideMessage(peer, 2, false); err != nil || !found {
		t.Fatalf("unhiding: found=%v err=%v", found, err)
	}
	if n, err := st.HiddenCount(peer); err != nil || n != 0 {
		t.Fatalf("hidden count after unhide: %d err=%v", n, err)
	}
	if hits, err := st.Search("newest", 10); err != nil || len(hits) != 1 {
		t.Fatalf("search should find it again: %+v err=%v", hits, err)
	}

	// A message this device does not hold cannot be hidden: the caller is told
	// nothing changed rather than being given a success.
	if found, err := st.HideMessage(peer, 99, true); err != nil || found {
		t.Fatalf("hiding a message that is not there: found=%v err=%v", found, err)
	}
}
