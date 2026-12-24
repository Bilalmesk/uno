package store

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
)

// A message's protection has three states, and the two that are not a positive
// "allowed" from Telegram both withhold. The ordering is what makes a later
// partial copy unable to open a protected message.
func TestProtectionStatesSurvivePartialCopies(t *testing.T) {
	// A cache written before this column existed: every row is unknown.
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema + `INSERT INTO messages(peer_key,msg_id,sender_key,text) VALUES('channel:10',42,'channel:10','do not forward this')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	old, err := st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if old.Noforwards != ProtectionUnknown {
		t.Fatalf("a row from before the column is %v, want unknown", old.Noforwards)
	}

	// Telegram says protected.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100, Text: "do not forward this", Noforwards: ProtectionProtected}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if got.Noforwards != ProtectionProtected {
		t.Fatalf("stored protection is %v, want protected", got.Noforwards)
	}

	// A later copy arrives without an answer. It must not open the message.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100, Text: "do not forward this"}); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if got.Noforwards != ProtectionProtected {
		t.Fatalf("a partial copy changed protection to %v, want protected", got.Noforwards)
	}

	// Nor may an explicit "allowed" from another device's copy open it.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100, Text: "do not forward this", Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if got.Noforwards != ProtectionProtected {
		t.Fatalf("an allowed copy downgraded a protected message to %v", got.Noforwards)
	}

	// An ordinary message carries the positive answer, and a page read carries it too.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 43, SenderKey: "channel:10", TS: 101, Text: "ordinary", Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	page, err := st.Messages("channel:10", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[int]Protection{}
	for _, m := range page {
		byID[m.MsgID] = m.Noforwards
	}
	if byID[42] != ProtectionProtected || byID[43] != ProtectionAllowed {
		t.Fatalf("page read gave 42=%v 43=%v, want protected and allowed", byID[42], byID[43])
	}
}

// The state travels to the page as a word it can compare, and a value nobody
// understands is refused rather than read as permission.
func TestProtectionTravelsAsAWordAndRefusesJunk(t *testing.T) {
	for _, state := range []Protection{ProtectionUnknown, ProtectionAllowed, ProtectionProtected} {
		b, err := json.Marshal(state)
		if err != nil {
			t.Fatal(err)
		}
		if want := `"` + state.String() + `"`; string(b) != want {
			t.Fatalf("marshalled %v as %s, want %s", state, b, want)
		}
		var back Protection
		if err := json.Unmarshal(b, &back); err != nil {
			t.Fatal(err)
		}
		if back != state {
			t.Fatalf("round trip gave %v, want %v", back, state)
		}
	}
	var p Protection
	if err := json.Unmarshal([]byte(`"maybe"`), &p); err == nil {
		t.Fatalf("an unknown word was accepted as %v", p)
	}
	if err := p.Scan(int64(7)); err == nil {
		t.Fatalf("a stored 7 was accepted as %v", p)
	}
}

// Recording an answer must not write a snapshot of the whole row back. The row
// can change while the question is out - a reaction, an edit, a counter - and
// the answer is only ever about the protection column.
func TestSetMessageProtectionLeavesTheRestOfTheRowAlone(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "protection.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100,
		Text: "before", Reactions: `[{"emoji":"+1","count":1}]`, Views: 7}); err != nil {
		t.Fatal(err)
	}
	// Work that landed after the question was asked.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100,
		Text: "edited while the answer was out", Reactions: `[{"emoji":"+1","count":9}]`, Views: 11}); err != nil {
		t.Fatal(err)
	}
	changed, err := st.SetMessageProtection("channel:10", 42, ProtectionAllowed)
	if err != nil || !changed {
		t.Fatalf("set protection: changed=%v err=%v", changed, err)
	}
	got, err := st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if got.Noforwards != ProtectionAllowed {
		t.Fatalf("protection is %v, want allowed", got.Noforwards)
	}
	if got.Text != "edited while the answer was out" || got.Views != 11 || got.Reactions != `[{"emoji":"+1","count":9}]` {
		t.Fatalf("the row was rewritten: %+v", got)
	}
	// A later allowed answer cannot open a protected message, and unknown is
	// not a state anything may write.
	if _, err := st.SetMessageProtection("channel:10", 42, ProtectionProtected); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetMessageProtection("channel:10", 42, ProtectionAllowed); err != nil {
		t.Fatal(err)
	}
	if got, err = st.GetMessage("channel:10", 42); err != nil || got.Noforwards != ProtectionProtected {
		t.Fatalf("a later allowed answer changed %v to %v (err %v)", ProtectionProtected, got.Noforwards, err)
	}
	if changed, err = st.SetMessageProtection("channel:10", 42, ProtectionUnknown); err != nil || changed {
		t.Fatalf("unknown was written back: changed=%v err=%v", changed, err)
	}
}
