package store

import "testing"

// An already readable legacy history must survive an accepted edit, while
// malformed optional metadata cannot prevent the current row and index update.
func TestEditHistoryLegacyAndMalformedAcceptedRevision(t *testing.T) {
	const peer = "user:721"
	const id = 921
	const previous = "first juniper"
	const current = "second magnolia"
	const next = "third hibiscus"
	for _, c := range []struct {
		name    string
		history string
	}{
		{"valid list control", `[{"text":"first juniper","ts":110}]`},
		{"legacy only", ""},
		{"empty array", "[]"},
		{"null", "null"},
		{"truncated list", `[{"text":`},
		{"wrong shape", `{"old":true}`},
		{"wrong element type", `["old"]`},
		{"wrong field type", `[{"text":7}]`},
		{"no readable entries", `[null,{"text":""}]`},
	} {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			keepEditsOn(t, st)
			putEditFixture(t, st, Message{PeerKey: peer, MsgID: id, SenderKey: peer, TS: 100, EditTS: 120, Text: current, Noforwards: ProtectionAllowed})
			if _, err := st.db.Exec("UPDATE messages SET edit_history=?, prev_text=?, prev_ts=? WHERE peer_key=? AND msg_id=?", c.history, previous, 110, peer, id); err != nil {
				t.Fatal(err)
			}
			before := historyOf(t, st, peer, id).Versions()
			if len(before) != 2 || before[0].Text != previous || before[0].TS != 110 || before[1].Text != current {
				t.Fatalf("fixture must remain readable before edit: %+v", before)
			}
			checkEditSearch(t, st, peer, "magnolia", current)
			editTo(t, st, peer, id, next, 130)
			checkEditSearch(t, st, peer, "hibiscus", next)
			checkEditSearch(t, st, peer, "magnolia", "")
			m := historyOf(t, st, peer, id)
			got := m.Versions()
			if m.Text != next || len(got) != 3 || got[0].Text != previous || got[0].TS != 110 || got[1].Text != current || got[1].TS != 120 || got[2].Text != next {
				t.Fatalf("accepted edit lost previously readable history: %+v; current=%q", got, m.Text)
			}
			if m.PrevText != current || m.PrevTS != 120 {
				t.Fatalf("legacy alias disagrees with the latest previous version: %+v", m)
			}
			// The helper must not also append an unchanged or stale revision.
			editTo(t, st, peer, id, "stale revision", 125)
			editTo(t, st, peer, id, next, 130)
			if again := historyOf(t, st, peer, id); again.EditHistory != m.EditHistory || again.Text != next {
				t.Fatalf("stale/duplicate revision rewrote history: %+v", again)
			}
		})
	}
}

func TestLegacyHistoryRepairRespectsRetention(t *testing.T) {
	for _, c := range []struct {
		name  string
		off   bool
		apply func(*Message)
	}{
		{"off", true, func(*Message) {}},
		{"protected", false, func(m *Message) { m.Noforwards = ProtectionProtected }},
		{"timer", false, func(m *Message) { m.TTL = 30 }},
		{"auto delete", false, func(m *Message) { m.AutoDelete = true }},
		{"hidden", false, func(m *Message) { b := true; m.EditHide = &b }},
	} {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			keepEditsOn(t, st)
			m := Message{PeerKey: "user:722", MsgID: 922, TS: 100, Text: "current magnolia", EditTS: 120, Noforwards: ProtectionAllowed}
			putEditFixture(t, st, m)
			if _, err := st.db.Exec("UPDATE messages SET edit_history=?, prev_text=?, prev_ts=? WHERE peer_key=? AND msg_id=?", `[{"text":`, "old juniper", 110, m.PeerKey, m.MsgID); err != nil {
				t.Fatal(err)
			}
			if c.off {
				if err := st.PutKV(KeepKey, `{"keep_edits":false}`); err != nil {
					t.Fatal(err)
				}
			}
			m.Text, m.EditTS = "new hibiscus", 130
			c.apply(&m)
			putEditFixture(t, st, m)
			got := historyOf(t, st, m.PeerKey, m.MsgID)
			if got.Text != m.Text || got.EditHistory != "" || got.PrevText != "" || got.PrevTS != 0 {
				t.Fatalf("a refused history was retained or the current update was lost: %+v", got)
			}
			checkEditSearch(t, st, m.PeerKey, "hibiscus", m.Text)
		})
	}
}
