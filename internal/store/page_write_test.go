package store

import (
	"encoding/json"
	"testing"
)

func putPendingPage(t *testing.T, st *Store, peerKey string, msgID int, text string) {
	t.Helper()
	media, err := json.Marshal(map[string]any{"kind": "page", "pending": true})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: peerKey, MsgID: msgID, TS: 30, Text: text, MediaKind: "page", MediaJSON: string(media)}); err != nil {
		t.Fatalf("upsert pending page: %v", err)
	}
}

// The preview Telegram sends names the page and nothing else, so the address is
// what has to find the messages waiting for it.
func TestPendingPageMessagesFindsTheMessagesWaitingForThatAddress(t *testing.T) {
	st := openTest(t)
	putPendingPage(t, st, "user:4", 11, "look at https://example.com/a_b?x=1")
	putPendingPage(t, st, "user:5", 12, "a different link https://example.com/other")
	if err := st.UpsertMessage(Message{PeerKey: "user:4", MsgID: 13, TS: 31, Text: "no link here", MediaKind: "text"}); err != nil {
		t.Fatal(err)
	}
	found, err := st.PendingPageMessages("https://example.com/a_b?x=1")
	if err != nil {
		t.Fatalf("find: %v", err)
	}
	if len(found) != 1 || found[0].MsgID != 11 || found[0].PeerKey != "user:4" {
		t.Fatalf("found %d messages, want the one carrying that address: %+v", len(found), found)
	}
	// The wildcards inside an address are escaped, so a page whose address
	// contains % or _ does not match everything.
	all, err := st.PendingPageMessages("%")
	if err != nil {
		t.Fatalf("find wildcard: %v", err)
	}
	if len(all) != 0 {
		t.Fatalf("a bare percent matched %d messages; the address was not escaped", len(all))
	}
}

func TestUpdateMessagePageReplacesAPendingPreview(t *testing.T) {
	st := openTest(t)
	putPendingPage(t, st, "user:4", 11, "https://example.com/a")
	resolved := `{"kind":"page","name":"Example","mime":"example.com","url":"https://example.com/a"}`
	next, ok, err := st.UpdateMessagePage("user:4", 11, func(string) (string, error) { return resolved, nil })
	if err != nil || !ok {
		t.Fatalf("update: ok=%v err=%v", ok, err)
	}
	if next != resolved {
		t.Fatalf("wrote %s", next)
	}
	saved, err := st.GetMessage("user:4", 11)
	if err != nil {
		t.Fatal(err)
	}
	if saved.MediaJSON != resolved {
		t.Fatalf("stored %s", saved.MediaJSON)
	}
	// Once resolved it is no longer waiting, so the next lookup finds nothing.
	again, err := st.PendingPageMessages("https://example.com/a")
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != 0 {
		t.Fatalf("a resolved preview still counted as pending: %+v", again)
	}
}

func TestUpdateMessagePageDoesNotRestoreADeletedRow(t *testing.T) {
	st := openTest(t)
	putPendingPage(t, st, "user:4", 11, "https://example.com/a")
	if err := st.DeleteMessage("user:4", 11); err != nil {
		t.Fatal(err)
	}
	_, ok, err := st.UpdateMessagePage("user:4", 11, func(string) (string, error) { return `{"kind":"page"}`, nil })
	if err != nil {
		t.Fatal(err)
	}
	if ok {
		t.Fatal("a deleted message took a preview update")
	}
}
