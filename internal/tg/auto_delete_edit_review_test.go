package tg

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestLateTimedEditNeverPublishesAPurgedBody(t *testing.T) {
	m, st := keepManager(t)
	ctx := t.Context()
	if err := m.SetKeep(ctx, KeepSettings{KeepDeleted: true, KeepEdits: true}); err != nil {
		t.Fatal(err)
	}
	// Telegram answers "allowed" for an ordinary message; the fixtures say so,
	// because a version is only kept where that answer exists.
	for _, row := range []store.Message{
		{PeerKey: "channel:9", MsgID: 8, Text: "synthetic previous", Noforwards: store.ProtectionAllowed},
		{PeerKey: "channel:9", MsgID: 9, Text: "synthetic normal previous", Noforwards: store.ProtectionAllowed},
		{PeerKey: "channel:10", MsgID: 8, Text: "synthetic sibling", Noforwards: store.ProtectionAllowed},
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	next := func() Event {
		select {
		case e := <-events:
			return e
		case <-time.After(time.Second):
			t.Fatal("missing expected event")
			return Event{}
		}
	}
	if err := m.onAnyDeleteMessages(ctx, tg.Entities{}, 9, []int{8}); err != nil {
		t.Fatal(err)
	}
	if e := next(); e.Type != "delete" || e.Data.(map[string]any)["kept"] != true {
		t.Fatal("test did not start with real opt-in retained event")
	}
	timed := &tg.Message{PeerID: &tg.PeerChannel{ChannelID: 9}, ID: 8, Date: 1765858600, EditDate: 1765858604, TTLPeriod: 5, Message: "synthetic timed edited"}
	if err := m.onAnyEditMessage(ctx, tg.Entities{}, timed); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage("channel:9", 8); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("timed row did not purge: %v", err)
	}
	if hits, err := st.SearchPeer(timed.Message, "channel:9", 10); err != nil || len(hits) != 0 {
		t.Fatalf("timed FTS rows: %d, %v", len(hits), err)
	}
	e := next()
	body, _ := json.Marshal(e.Data)
	if e.Type != "delete" || strings.Contains(string(body), timed.Message) {
		t.Errorf("purged edit emitted %s with raw edited body=%v", e.Type, strings.Contains(string(body), timed.Message))
	} else {
		data := e.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if data["peer_key"] != "channel:9" || len(ids) != 1 || ids[0] != 8 || data["kept"] == true {
			t.Error("deletion event did not apply only to the exact removed row")
		}
	}
	if sibling, err := st.GetMessage("channel:10", 8); err != nil || sibling.Text != "synthetic sibling" {
		t.Fatal("different chat's same-ID row changed")
	}
	plain := &tg.Message{PeerID: &tg.PeerChannel{ChannelID: 9}, ID: 9, Date: 1765858500, EditDate: 1765858605, Message: "synthetic normal edited"}
	if err := m.onAnyEditMessage(ctx, tg.Entities{}, plain); err != nil {
		t.Fatal(err)
	}
	e = next()
	if e.Type != "message" || e.Data.(map[string]any)["edited"] != true {
		t.Fatal("ordinary edit stopped publishing normally")
	}
	if v, err := st.GetMessage("channel:9", 9); err != nil || v.Text != plain.Message || v.PrevText != "synthetic normal previous" {
		t.Fatalf("ordinary opt-in edit behavior changed: err=%v", err)
	}
}
