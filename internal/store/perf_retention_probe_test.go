package store

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestPerfFirstInsertKeepsNoForbiddenHistory(t *testing.T) {
	for _, name := range []string{"off", "unknown", "protected", "timer", "hidden", "auto-delete"} {
		t.Run(name, func(t *testing.T) {
			st := openTest(t)
			if name != "off" {
				keepEditsOn(t, st)
			}
			m := Message{PeerKey: "user:7", MsgID: 1, SenderKey: "user:7", Text: "current dummy", Noforwards: ProtectionAllowed,
				EditHistory: `[{"text":"dummy older","ts":1}]`, PrevText: "dummy older", PrevTS: 1}
			switch name {
			case "unknown":
				m.Noforwards = ProtectionUnknown
			case "protected":
				m.Noforwards = ProtectionProtected
			case "timer":
				m.TTL = 10
			case "hidden":
				hide := true
				m.EditHide = &hide
			case "auto-delete":
				m.AutoDelete = true
			}
			if err := st.UpsertMessage(m); err != nil {
				t.Fatal(err)
			}
			var raw, prev string
			var ts int64
			if err := st.db.QueryRow("SELECT edit_history, prev_text, prev_ts FROM messages WHERE peer_key=? AND msg_id=?", m.PeerKey, m.MsgID).Scan(&raw, &prev, &ts); err != nil {
				t.Fatal(err)
			}
			if raw != "" || prev != "" || ts != 0 {
				t.Errorf("first insert retained forbidden synthetic version: history=%v previous=%v timestamp=%v", raw != "", prev != "", ts != 0)
			}
		})
	}
}

func TestPerfSuppliedHistoryAlwaysBounded(t *testing.T) {
	for _, prior := range []bool{false, true} {
		t.Run(fmt.Sprint("prior=", prior), func(t *testing.T) {
			st := openTest(t)
			keepEditsOn(t, st)
			m := Message{PeerKey: "user:7", MsgID: 1, SenderKey: "user:7", Text: "current dummy", Noforwards: ProtectionAllowed}
			if prior {
				if err := st.UpsertMessage(m); err != nil {
					t.Fatal(err)
				}
			}
			var versions []EditVersion
			for i := 0; i < MaxEditHistory+5; i++ {
				versions = append(versions, EditVersion{Text: fmt.Sprint("dummy version ", i), TS: int64(i)})
			}
			raw, err := json.Marshal(versions)
			if err != nil {
				t.Fatal(err)
			}
			m.EditHistory = string(raw)
			if err := st.UpsertMessage(m); err != nil {
				t.Fatal(err)
			}
			var saved string
			if err := st.db.QueryRow("SELECT edit_history FROM messages WHERE peer_key=? AND msg_id=?", m.PeerKey, m.MsgID).Scan(&saved); err != nil {
				t.Fatal(err)
			}
			got := decodeEditHistory(saved)
			if len(got) != MaxEditHistory || got[0] != versions[5] || got[len(got)-1] != versions[len(versions)-1] {
				t.Errorf("supplied history escaped bound: %d versions, want newest %d", len(got), MaxEditHistory)
			}
		})
	}
}
