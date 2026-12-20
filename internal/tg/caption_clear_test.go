package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

// captionFake answers one caption clear and records exactly what was asked for.
// The update it returns carries no media, which is the shape this test needs:
// the request never had media, so the row must not lose the photo.
type captionFake struct {
	t      *testing.T
	calls  int
	refuse bool
}

// The whole interface, not only the method under test: messageActionRPC is two
// methods, and a fake that implements one of them does not compile as the other.
func (f *captionFake) MessagesForwardMessages(_ context.Context, r *tg.MessagesForwardMessagesRequest) (tg.UpdatesClass, error) {
	f.t.Fatalf("a caption clear must never forward anything: %+v", r)
	return nil, errors.New("unexpected forward")
}

func (f *captionFake) MessagesEditMessage(_ context.Context, r *tg.MessagesEditMessageRequest) (tg.UpdatesClass, error) {
	f.calls++
	text, set := r.GetMessage()
	if !set {
		f.t.Fatal("the clear went out with the message field unset, which means \"leave the text alone\"")
	}
	if text != "" {
		f.t.Fatalf("clear sent text %q", text)
	}
	if r.Media != nil {
		f.t.Fatalf("clear sent media %+v", r.Media)
	}
	if f.refuse {
		return nil, errors.New("MESSAGE_EMPTY")
	}
	return &tg.Updates{Updates: []tg.UpdateClass{
		&tg.UpdateEditMessage{Message: &tg.Message{ID: 21, PeerID: &tg.PeerUser{UserID: 4}, Out: true, Date: 20, EditDate: 60, Message: ""}},
	}}, nil
}

func captionFixture(t *testing.T) *Manager {
	t.Helper()
	m, _ := actionFixture(t, false)
	if err := m.st.UpsertMessage(store.Message{
		PeerKey: "user:4", MsgID: 21, TS: 20, Out: true, Text: "the caption",
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":7}`,
	}); err != nil {
		t.Fatal(err)
	}
	return m
}

// A caption is a media message's text, so removing it is an edit like any
// other - but the media is not the text and must survive it.
func TestClearingACaptionSendsTheEmptyFormAndKeepsTheMedia(t *testing.T) {
	m := captionFixture(t)
	f := &captionFake{t: t}
	saved, err := m.editMessage(t.Context(), f, func() bool { return true }, "user:4", 21, "", nil)
	if err != nil || f.calls != 1 {
		t.Fatalf("clear: %+v err=%v calls=%d", saved, err, f.calls)
	}
	if saved.Text != "" {
		t.Fatalf("caption survived the clear: %q", saved.Text)
	}
	if saved.MediaKind != "photo" || saved.MediaJSON == "" {
		t.Fatalf("the clear took the media with it: kind=%q json=%q", saved.MediaKind, saved.MediaJSON)
	}
	row, err := m.st.GetMessage("user:4", 21)
	if err != nil || row.MediaKind != "photo" || row.Text != "" {
		t.Fatalf("stored row after the clear: %+v err=%v", row, err)
	}
}

// The same empty text on a message with nothing to keep is refused before any
// request is built, because the edit would leave an empty message behind.
func TestClearingIsRefusedOnAMessageWithNoMedia(t *testing.T) {
	m := captionFixture(t)
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: 22, TS: 20, Out: true, Text: "just words"}); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"", "   \n\t"} {
		if _, err := m.EditMessage(t.Context(), "user:4", 22, text, nil); !errors.Is(err, ErrMessageEmpty) {
			t.Fatalf("blank edit of a text message (%q): %v", text, err)
		}
	}
}

// A media message's blank edit gets past validation: with no client attached
// the next thing it can report is the offline error, not "empty".
func TestABlankEditOfAMediaMessageIsNotRefusedAsEmpty(t *testing.T) {
	m := captionFixture(t)
	if _, err := m.EditMessage(t.Context(), "user:4", 21, "", nil); errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("a caption clear was refused as an empty message: %v", err)
	}
	if _, err := m.EditMessage(t.Context(), "user:4", 21, "   ", nil); errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("a whitespace caption clear was refused as an empty message: %v", err)
	}
}

// Telegram's answer is passed through rather than reported as success: if it
// refuses the clear, the row keeps its caption and the caller hears about it.
func TestARefusedClearIsNotReportedAsSuccess(t *testing.T) {
	m := captionFixture(t)
	f := &captionFake{t: t, refuse: true}
	if _, err := m.editMessage(t.Context(), f, func() bool { return true }, "user:4", 21, "", nil); err == nil {
		t.Fatal("a refused clear was reported as success")
	}
	row, err := m.st.GetMessage("user:4", 21)
	if err != nil || row.Text != "the caption" || row.MediaKind != "photo" {
		t.Fatalf("refused clear changed the row: %+v err=%v", row, err)
	}
}
