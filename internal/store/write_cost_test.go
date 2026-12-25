package store

import (
	"testing"
)

// TestKeepSettingIsReadOnceForManyWrites is the number the hot path is held to.
//
// Every message written asks whether the edit switch is on. Reading it from the
// database on every write was one extra statement per message - about a fifth of
// the cost of an upsert - for a value that changes when a person flips a switch.
// The count below fails if that read comes back, which is how this was found.
func TestKeepSettingIsReadOnceForManyWrites(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	m := Message{PeerKey: "user:9", MsgID: 1, SenderKey: "user:9", TS: 100, Text: "a line", Noforwards: ProtectionAllowed}
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	// The first write that replaces a row reads it; every write after that must
	// not. An insert asks nothing, because there is no wording to keep.
	m.EditTS = 1
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	reads := st.KeepSettingReads()
	for i := 0; i < 200; i++ {
		m.EditTS = int64(i + 1)
		m.Text = "a line"
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	if got := st.KeepSettingReads() - reads; got != 0 {
		t.Fatalf("the write path asked the database for the setting %d times after the first read", got)
	}
	// A switch flipped on the settings screen is in force for the very next
	// message written. The cache is only worth having if it cannot answer with
	// what the setting used to be: a settings change that waits for a restart is
	// a bug that looks like the setting is broken.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":false}`); err != nil {
		t.Fatal(err)
	}
	m.EditTS = 500
	m.Text = "the wording after the switch went off"
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory != "" || kept.PrevText != "" {
		t.Fatalf("a write after the switch went off still kept a version: %+v", kept)
	}
	// And back on again, in the other direction.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	m.EditTS = 501
	m.Text = "the wording after the switch came back on"
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory == "" {
		t.Fatalf("a write after the switch came back on kept nothing: %+v", kept)
	}
}
