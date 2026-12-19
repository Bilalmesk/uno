package store

import "testing"

// A pinned message survives a dialog snapshot that does not carry one, and an
// explicit unpin clears it. Both halves matter: the first keeps a refresh from
// hiding the banner, the second keeps a real unpin from being ignored.
func TestDialogPinnedMessageSurvivesSnapshotsAndClears(t *testing.T) {
	st, err := Open(t.TempDir() + "/pinned.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	if err := st.UpsertDialog(Dialog{PeerKey: "channel:7", TopMessage: 40}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogPinnedMessage("channel:7", 12); err != nil {
		t.Fatal(err)
	}
	// A later snapshot of the same dialog, carrying no pinned message.
	if err := st.UpsertDialog(Dialog{PeerKey: "channel:7", TopMessage: 44, Unread: 2}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].PinnedMessage != 12 || rows[0].TopMessage != 44 || rows[0].Unread != 2 {
		t.Fatalf("after a snapshot without a pin: %+v", rows)
	}

	// A snapshot that does carry one replaces it.
	if err := st.UpsertDialog(Dialog{PeerKey: "channel:7", TopMessage: 45, PinnedMessage: 30}); err != nil {
		t.Fatal(err)
	}
	rows, err = st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].PinnedMessage != 30 {
		t.Fatalf("a snapshot with a pin must replace it: %+v", rows[0])
	}

	// Unpinning is explicit, and it sticks against the next plain snapshot.
	if err := st.SetDialogPinnedMessage("channel:7", 0); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: "channel:7", TopMessage: 46}); err != nil {
		t.Fatal(err)
	}
	rows, err = st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].PinnedMessage != 0 {
		t.Fatalf("an unpin must not come back: %+v", rows[0])
	}
}
