package store

import (
	"path/filepath"
	"testing"
)

// Telegram sends a message more than once, and not every copy carries the same
// fields: a dialog refresh or a bare update can arrive without the media, the
// entities or the keyboard the first copy had. A later copy must not turn a
// photo into a blank row, or a link into plain text.
func TestPartialCopyDoesNotEraseWhatAnEarlierCopyKnew(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	full := Message{
		PeerKey: "channel:9", MsgID: 41, SenderKey: "user:5", TS: 1700000000,
		Text: "tap the TV button above", Out: false, ReplyTo: 40,
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":77}`,
		Entities:      `[{"t":"texturl","o":4,"l":3,"u":"https://example.com/x"}]`,
		InlineButtons: `[[{"text":"Connect","url":"https://example.com/login"}]]`,
	}
	if err := st.UpsertMessage(full); err != nil {
		t.Fatal(err)
	}
	partial := full
	partial.Text = ""
	partial.MediaKind = ""
	partial.MediaJSON = ""
	partial.Entities = ""
	partial.InlineButtons = ""
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(full.PeerKey, full.MsgID)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaKind != "photo" || got.MediaJSON == "" {
		t.Errorf("a partial copy erased the media: kind=%q json=%q", got.MediaKind, got.MediaJSON)
	}
	if got.Entities == "" {
		t.Error("a partial copy erased the entities, so a link became plain text")
	}
	if got.InlineButtons == "" {
		t.Error("a partial copy erased the keyboard")
	}
	if got.Text != full.Text {
		t.Errorf("a partial copy erased the text: %q", got.Text)
	}
}
