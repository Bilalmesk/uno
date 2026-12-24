package store

import "testing"

// A quote is answered from the cache: the name and the first line of the
// message being quoted travel with the page, so the interface never asks for a
// message it already holds. The message being quoted is often outside the page
// that is loaded, which is the case this exists for.
func TestReplyPreviewsComeFromTheCache(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertPeer(Peer{Key: "user:1", Kind: "user", ID: 1, Title: "Bilal"}); err != nil {
		t.Fatal(err)
	}
	original := Message{PeerKey: "user:1", MsgID: 10, SenderKey: "user:1", TS: 100, Text: "the original line"}
	if err := st.UpsertMessage(original); err != nil {
		t.Fatal(err)
	}
	// The page holds only the reply, not the message it quotes.
	page := []Message{{PeerKey: "user:1", MsgID: 11, SenderKey: "user:1", TS: 200, Text: "a reply", ReplyTo: 10}}

	got, err := st.FillReplyPreviews(t.Context(), "user:1", page)
	if err != nil {
		t.Fatal(err)
	}
	preview, ok := got[10]
	if !ok {
		t.Fatalf("no preview for the quoted message: %+v", got)
	}
	if preview.Name != "Bilal" || preview.Text != "the original line" {
		t.Fatalf("preview: %+v", preview)
	}

	// A reply to a message this device never kept has no preview, and says so
	// by being absent rather than by inventing one.
	missing, err := st.FillReplyPreviews(t.Context(), "user:1", []Message{{PeerKey: "user:1", MsgID: 12, TS: 300, ReplyTo: 99}})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := missing[99]; ok {
		t.Fatalf("a message that was never kept produced a preview: %+v", missing)
	}

	// A quoted message that is already on the page needs no second read.
	present, err := st.FillReplyPreviews(t.Context(), "user:1", []Message{
		{PeerKey: "user:1", MsgID: 10, TS: 100},
		{PeerKey: "user:1", MsgID: 11, TS: 200, ReplyTo: 10},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(present) != 0 {
		t.Fatalf("a quote of a message on the page was looked up again: %+v", present)
	}
}
