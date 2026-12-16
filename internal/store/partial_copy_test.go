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

// The other half of the same contract, and the half nothing tested: preserving
// a field on a partial copy must not stop a real edit from clearing it. An edit
// raises edit_ts, so the incoming value wins even when it is empty.
func TestAnEditThatEmptiesACaptionStillEmptiesIt(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	full := Message{
		PeerKey: "channel:9", MsgID: 42, TS: 1700000000, Text: "a caption",
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":78}`,
	}
	if err := st.UpsertMessage(full); err != nil {
		t.Fatal(err)
	}
	edited := full
	edited.Text = ""
	edited.EditTS = full.TS + 60
	if err := st.UpsertMessage(edited); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(full.PeerKey, full.MsgID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Text != "" {
		t.Errorf("an edit that emptied the caption left it as %q", got.Text)
	}
	if got.EditTS != edited.EditTS {
		t.Errorf("the edit did not raise edit_ts: %d", got.EditTS)
	}
}

// The same for media: an edit that clears it clears both halves of it, and
// preservation must not keep half a photo behind.
func TestAnEditThatClearsTheMediaStillClearsIt(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	full := Message{
		PeerKey: "channel:9", MsgID: 43, TS: 1700000000, Text: "x",
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":79}`,
	}
	if err := st.UpsertMessage(full); err != nil {
		t.Fatal(err)
	}
	edited := full
	edited.MediaKind = ""
	edited.MediaJSON = ""
	edited.EditTS = full.TS + 60
	if err := st.UpsertMessage(edited); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(full.PeerKey, full.MsgID)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaKind != "" || got.MediaJSON != "" {
		t.Errorf("an edit that cleared the media left kind=%q json=%q", got.MediaKind, got.MediaJSON)
	}
}

// A copy can carry the media kind and no JSON, and the JSON guard has to look
// at the JSON: keyed on the kind it kept nothing back and left a row with a
// photo kind and no photo, which renders as a dead line.
func TestAPartialCopyWithAKindAndNoJSONKeepsTheJSON(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	full := Message{
		PeerKey: "channel:9", MsgID: 46, TS: 1700000000, Text: "x",
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":80}`,
	}
	if err := st.UpsertMessage(full); err != nil {
		t.Fatal(err)
	}
	partial := full
	partial.MediaJSON = ""
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(full.PeerKey, full.MsgID)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaJSON != full.MediaJSON {
		t.Errorf("a copy with the kind and no JSON erased the JSON: kind=%q json=%q", got.MediaKind, got.MediaJSON)
	}
}
