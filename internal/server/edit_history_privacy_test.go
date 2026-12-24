package server

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// TestTheMessagesAnswerCarriesNoVersionForAMessageThatMayNotKeepOne is the one
// assertion the feature exists for: what a client actually receives. The store
// tests assert the row and a marshalled copy of it; this drives the handler, so
// the answer itself is covered rather than simulated.
//
// The protected row is written the way an older build would have left it - a
// version list at rest and noforwards set - because the redaction at the answer
// is the belt for exactly that case.
func TestTheMessagesAnswerCarriesNoVersionForAMessageThatMayNotKeepOne(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, mgr, hub, nil)
	if err := st.PutKV(store.KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(store.Peer{Key: "user:5", ID: 5, Kind: store.KindUser}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: "user:5", TopMessage: 2}); err != nil {
		t.Fatal(err)
	}
	for _, m := range []store.Message{
		{PeerKey: "user:5", MsgID: 1, SenderKey: "user:5", TS: 100, Text: "the protected one", Noforwards: store.ProtectionProtected},
		{PeerKey: "user:5", MsgID: 2, SenderKey: "user:5", TS: 200, Text: "the allowed one", Noforwards: store.ProtectionAllowed},
	} {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	// What an older build left behind, on both rows, written over a second
	// connection so it is in a state the store's own paths would not produce.
	raw, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "db.sqlite")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = raw.Close() })
	if _, err := raw.Exec(`UPDATE messages SET edit_history = '[{"text":"older protected wording","ts":110}]', prev_text = 'older protected wording', prev_ts = 110 WHERE msg_id = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`UPDATE messages SET edit_history = '[{"text":"older allowed wording","ts":210}]', prev_text = 'older allowed wording', prev_ts = 210 WHERE msg_id = 2`); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/messages?peer=user:5", nil))
	if rec.Code != 200 {
		t.Fatalf("GET /api/messages: %d %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("the answer is not the documented shape: %v", err)
	}
	byID := map[float64]map[string]any{}
	for _, m := range body.Messages {
		id, _ := m["msg_id"].(float64)
		byID[id] = m
	}
	protected, ok := byID[1]
	if !ok {
		t.Fatalf("the protected message is missing from the answer: %s", rec.Body.String())
	}
	if _, carries := protected["edit_history"]; carries {
		t.Fatalf("the answer carries the list for a protected message: %v", protected)
	}
	if _, carries := protected["prev_text"]; carries {
		t.Fatalf("the answer carries the previous version for a protected message: %v", protected)
	}
	// Positive control: an allowed message keeps its version in the same answer,
	// so an empty list for an unrelated reason cannot read as a pass.
	allowed, ok := byID[2]
	if !ok {
		t.Fatalf("the allowed message is missing from the answer: %s", rec.Body.String())
	}
	if got, _ := allowed["edit_history"].(string); got == "" {
		t.Fatalf("the allowed message lost its version, so the negative above proves nothing: %v", allowed)
	}
}
