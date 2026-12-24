package store

import "testing"

// The legacy reader already supports a single previous version and tolerates
// malformed history. An accepted edit must not drop the visible legacy version
// or make the current message/FTS unwritable because of optional metadata.
func TestEditHistoryLegacyAndMalformedAcceptedRevisionProof(t *testing.T) {
	const peer = "user:721"
	const id = 921
	const previous = "first juniper"
	const current = "second magnolia"
	const next = "third hibiscus"
	for _, c := range []struct{
		name string
		history string
	}{
		{"valid list control", `[{"text":"first juniper","ts":110}]`},
		{"legacy only", ""},
		{"truncated list", `[{"text":`},
		{"wrong shape", `{"old":true}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			keepEditsOn(t, st)
			putEditFixture(t, st, Message{PeerKey:peer, MsgID:id, SenderKey:peer, TS:100, EditTS:120, Text:current, Noforwards:ProtectionAllowed})
			if _, err := st.db.Exec("UPDATE messages SET edit_history=?, prev_text=?, prev_ts=? WHERE peer_key=? AND msg_id=?", c.history, previous, 110, peer, id); err != nil { t.Fatal(err) }
			before := historyOf(t, st, peer, id).Versions()
			if len(before)!=2 || before[0].Text!=previous || before[0].TS!=110 || before[1].Text!=current {
				t.Fatalf("fixture must remain readable before edit: %+v",before)
			}
			checkEditSearch(t,st,peer,"magnolia",current)
			if err := st.UpsertMessage(Message{PeerKey:peer, MsgID:id, SenderKey:peer, TS:100, EditTS:130, Text:next, Noforwards:ProtectionAllowed}); err != nil {
				t.Fatalf("optional history blocked accepted revision/current text: %v", err)
			}
			checkEditSearch(t,st,peer,"hibiscus",next)
			checkEditSearch(t,st,peer,"magnolia","")
			m := historyOf(t, st, peer, id)
			got := m.Versions()
			if m.Text!=next || len(got)!=3 || got[0].Text!=previous || got[0].TS!=110 || got[1].Text!=current || got[1].TS!=120 || got[2].Text!=next {
				t.Fatalf("accepted edit lost previously readable history: %+v; current=%q",got,m.Text)
			}
		})
	}
}
