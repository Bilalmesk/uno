package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

func TestDialogSnapshotCannotReplaceEditedMessageInCache(t *testing.T) {
	m := dialogPageManager(t)
	peer := &tg.PeerChannel{ChannelID: 19}
	fresh := &tg.Message{ID: 8, PeerID: peer, Date: 90, EditDate: 150, Message: "corrected nightingale"}
	if err := m.onAnyEditMessage(t.Context(), tg.Entities{}, fresh); err != nil {
		t.Fatal(err)
	}
	// The same dialog-page cache path used by normal account synchronization,
	// with a synthetic server snapshot taken before that edit.
	if err := m.cacheDialogsPage(&tg.MessagesDialogs{
		Dialogs:  []tg.DialogClass{&tg.Dialog{Peer: peer, TopMessage: 8}},
		Messages: []tg.MessageClass{&tg.Message{ID: 8, PeerID: peer, Date: 90, Message: "old warbler"}},
	}); err != nil {
		t.Fatal(err)
	}
	cached, err := m.st.Messages("channel:19", 0, 10)
	if err != nil || len(cached) != 1 || cached[0].Text != fresh.Message || cached[0].EditTS != 150 {
		t.Fatalf("stale preview snapshot rolled back the edit: %+v, %v", cached, err)
	}
	hits, err := m.st.SearchPeer("nightingale", "channel:19", 10)
	if err != nil || len(hits) != 1 || hits[0].Text != fresh.Message {
		t.Fatalf("edited content missing in search: %+v, %v", hits, err)
	}
	stale, err := m.st.SearchPeer("warbler", "channel:19", 10)
	if err != nil || len(stale) != 0 {
		t.Fatalf("obsolete term was indexed: %+v, %v", stale, err)
	}
}
