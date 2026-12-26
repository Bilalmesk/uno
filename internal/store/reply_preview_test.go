package store

import (
	"context"
	"path/filepath"
	"testing"
)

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

// A message hidden on this device is hidden in a quote as well. Hiding removes
// the row from the page, so the quote is the one place its first line would
// still be on screen - and a hide that leaves the words visible somewhere else
// is not a hide.
func TestReplyPreviewSkipsAHiddenOriginal(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertPeer(Peer{Key: "user:1", Kind: "user", ID: 1, Title: "Bilal"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 10, SenderKey: "user:1", TS: 100, Text: "the original line"}); err != nil {
		t.Fatal(err)
	}
	page := []Message{{PeerKey: "user:1", MsgID: 11, SenderKey: "user:1", TS: 200, Text: "a reply", ReplyTo: 10}}

	before, err := st.FillReplyPreviews(t.Context(), "user:1", page)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := before[10]; !ok {
		t.Fatalf("the quote had no preview before the hide: %+v", before)
	}

	if found, err := st.HideMessage("user:1", 10, true); err != nil || !found {
		t.Fatalf("hiding the quoted message: found=%v err=%v", found, err)
	}

	after, err := st.FillReplyPreviews(t.Context(), "user:1", page)
	if err != nil {
		t.Fatal(err)
	}
	if preview, ok := after[10]; ok {
		t.Fatalf("a hidden message still printed its first line in a quote: %+v", preview)
	}
}

// One quote, asked for on its own: the cache answers with the name and the
// first line, and a message this device does not hold is not invented.
func TestReplyPreviewOfAnswersOneQuote(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "quote.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertPeer(Peer{Key: "user:2", Kind: KindUser, ID: 2, Title: "Karim"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 40, SenderKey: "user:2", Text: "the line that was quoted"}); err != nil {
		t.Fatal(err)
	}

	got, ok, err := st.ReplyPreviewOf(context.Background(), "user:1", 40)
	if err != nil || !ok {
		t.Fatalf("preview = %+v, %v, %v; want the cached row", got, ok, err)
	}
	if got.Name != "Karim" || got.Text != "the line that was quoted" {
		t.Fatalf("preview = %+v, want the name and the line", got)
	}

	if _, ok, err := st.ReplyPreviewOf(context.Background(), "user:1", 41); err != nil || ok {
		t.Fatalf("an uncached id answered: ok=%v err=%v", ok, err)
	}

	// A message hidden on this device is hidden in a quote too.
	if _, err := st.HideMessage("user:1", 40, true); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.ReplyPreviewOf(context.Background(), "user:1", 40); err != nil || ok {
		t.Fatalf("a hidden message answered a quote: ok=%v err=%v", ok, err)
	}
}

// A message this device holds and hides is not the same as one it does not
// hold: the first is an answer a quote must not fetch, the second may be.
func TestReplyPreviewHiddenTellsHeldAndHiddenFromAbsent(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 50, SenderKey: "user:2", Text: "kept"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:1", MsgID: 51, SenderKey: "user:2", Text: "hidden"}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.HideMessage("user:1", 51, true); err != nil || !ok {
		t.Fatalf("hiding the message: ok=%v err=%v", ok, err)
	}
	for _, c := range []struct {
		id   int
		want bool
		why  string
	}{
		{50, false, "a visible message is not hidden"},
		{51, true, "a hidden message is"},
		{52, false, "a message this device does not hold is not hidden"},
	} {
		got, hiddenErr := st.ReplyPreviewHidden(context.Background(), "user:1", c.id)
		if hiddenErr != nil || got != c.want {
			t.Fatalf("hidden(%d) = %v, %v; want %v: %s", c.id, got, hiddenErr, c.want, c.why)
		}
	}
}
