package tg

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

// Proof-only fixture for the manager's real edit handler. No Telegram transport.
// A history entry must be created by an accepted replacement, not merely a
// different text arriving from an older revision.
func TestRejectedEditDoesNotInventPreviousVersion(t *testing.T) {
	m, st := keepManager(t)
	ctx := t.Context()
	if err := m.SetKeep(ctx, KeepSettings{KeepEdits: true}); err != nil {
		t.Fatal(err)
	}
	const peer = "channel:9"
	const id = 91
	const original = "synthetic original amber"
	const accepted = "synthetic accepted cobalt"
	const stale = "synthetic stale violet"
	const newest = "synthetic newest silver"
	const base = 1765858500
	if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: id, TS: base,
		Text: original, Noforwards: store.ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	events, stop := m.hub.Subscribe()
	defer stop()
	step := func(edit int, body string) (store.Message, store.Message) {
		t.Helper()
		if err := m.onAnyEditMessage(ctx, tg.Entities{}, &tg.Message{
			PeerID: &tg.PeerChannel{ChannelID: 9}, ID: id, Date: base, EditDate: edit, Message: body,
		}); err != nil {
			t.Fatal(err)
		}
		saved, err := st.GetMessage(peer, id)
		if err != nil {
			t.Fatal(err)
		}
		var published store.Message
		select {
		case event := <-events:
			if event.Type != "message" {
				t.Fatalf("unexpected event kind %s", event.Type)
			}
			wire, err := json.Marshal(event.Data)
			if err != nil {
				t.Fatal(err)
			}
			var payload struct { Message store.Message }
			if err := json.Unmarshal(wire, &payload); err != nil {
				t.Fatal(err)
			}
			published = payload.Message
		case <-time.After(time.Second):
			t.Fatal("no published message")
		}
		return saved, published
	}
	first, firstEvent := step(base+20, accepted)
	if first.Text != accepted || first.EditTS != base+20 || first.PrevText != original ||
		first.EditHistory == "" || firstEvent.EditHistory != first.EditHistory {
		t.Fatal("positive control: accepted edit did not retain original in row and live event")
	}
	t.Log("proof: positive accepted replacement recorded once")
	late, lateEvent := step(base+10, stale)
	if late.Text != accepted || late.EditTS != base+20 {
		t.Fatal("stale edit unexpectedly replaced current content")
	}
	if late.PrevText != first.PrevText || late.PrevTS != first.PrevTS || late.EditHistory != first.EditHistory {
		t.Error("regression: rejected stale revision changed persisted history")
	}
	if lateEvent.PrevText != firstEvent.PrevText || lateEvent.EditHistory != firstEvent.EditHistory {
		t.Error("regression: rejected stale revision changed live history")
	}
	duplicate, _ := step(base+20, accepted)
	if duplicate.EditHistory != late.EditHistory {
		t.Error("duplicate accepted revision changed persisted history")
	}
	next, _ := step(base+30, newest)
	if next.Text != newest || next.PrevText != accepted {
		t.Fatal("positive control: new accepted replacement not recorded")
	}
	versions := next.Versions()
	if len(versions) != 3 || versions[0].Text != original || versions[1].Text != accepted || versions[2].Text != newest {
		t.Errorf("regression: expected exactly three logical versions, got %d",len(versions))
	}
}
