package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type draftFake struct {
	requests []*tg.MessagesSaveDraftRequest
	err      error
}

func (f *draftFake) MessagesSaveDraft(_ context.Context, req *tg.MessagesSaveDraftRequest) (bool, error) {
	f.requests = append(f.requests, req)
	if f.err != nil {
		return false, f.err
	}
	return true, nil
}

// SaveDraft sends messages.saveDraft with the chat's input peer and the
// composer text; an empty text is the way Telegram clears a draft. It is the
// text only (no reply target yet), and a text over the shared 4096-unit
// ceiling is refused before the call.
func TestSaveDraftSendsTextAndClearsWithEmpty(t *testing.T) {
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 555, Title: "Sample"}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 99, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	f := &draftFake{}
	if err := m.saveDraft(t.Context(), f, "user:17", "half written thought", nil); err != nil {
		t.Fatal(err)
	}
	if len(f.requests) != 1 || f.requests[0].Message != "half written thought" {
		t.Fatalf("draft requests: %+v", f.requests)
	}
	if u, ok := f.requests[0].Peer.(*tg.InputPeerUser); !ok || u.UserID != 17 || u.AccessHash != 555 {
		t.Fatalf("draft peer: %#v", f.requests[0].Peer)
	}
	if f.requests[0].ReplyTo != nil || f.requests[0].NoWebpage {
		t.Fatalf("draft carried fields it does not set: %+v", f.requests[0])
	}

	// An empty message is a real call: that is how Telegram clears the draft.
	if err := m.saveDraft(t.Context(), f, "user:17", "", nil); err != nil || len(f.requests) != 2 || f.requests[1].Message != "" {
		t.Fatalf("clear draft: %+v err=%v", f.requests, err)
	}
	// A channel/supergroup uses its input channel.
	if err := m.saveDraft(t.Context(), f, "channel:9", "post draft", nil); err != nil {
		t.Fatal(err)
	}
	if c, ok := f.requests[2].Peer.(*tg.InputPeerChannel); !ok || c.ChannelID != 9 || c.AccessHash != 99 {
		t.Fatalf("channel draft peer: %#v", f.requests[2].Peer)
	}
	// An unknown peer is refused before the call.
	if err := m.saveDraft(t.Context(), f, "user:999", "x", nil); err == nil || len(f.requests) != 3 {
		t.Fatalf("unknown peer: calls=%d err=%v", len(f.requests), err)
	}
	// Telegram refusing is passed back as a failure.
	f.err = errors.New("DRAFT_TOO_LONG")
	if err := m.saveDraft(t.Context(), f, "user:17", "x", nil); err == nil {
		t.Fatal("server refusal reported as success")
	}
}

func TestSaveDraftRefusesOverCeilingTextBeforeCalling(t *testing.T) {
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	m.client = nil
	long := make([]rune, MaxMessageTextUnits+1)
	for i := range long {
		long[i] = 'a'
	}
	// Over the ceiling is refused by SaveDraft's own validation (before the
	// connection check): it would fail on the server after the user typed it.
	if err := m.SaveDraft(t.Context(), "user:17", string(long), nil); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("over ceiling err = %v", err)
	}
	// Invalid UTF-8 is refused.
	if err := m.SaveDraft(t.Context(), "user:17", string([]byte{0xff, 0xfe}), nil); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("invalid utf8 err = %v", err)
	}
	// Without a client the draft is refused as offline, not panicking.
	if err := m.SaveDraft(t.Context(), "user:17", "hi", nil); !errors.Is(err, ErrDraftOffline) {
		t.Fatalf("offline err = %v", err)
	}
}
