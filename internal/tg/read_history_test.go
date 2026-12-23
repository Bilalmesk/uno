package tg

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestReadThroughDispatch(t *testing.T) {
	for _, name := range []string{"user", "chat", "channel"} {
		t.Run(name, func(t *testing.T) {
			m, f := actionFixture(t, name == "channel")
			want := "read"
			if name == "channel" {
				want = "read channel"
			}
			if name == "chat" {
				f.key = "chat:4"
				if err := m.st.UpsertPeer(store.Peer{Key: f.key, Kind: store.KindChat, ID: 4}); err != nil {
					t.Fatal(err)
				}
				if err := m.st.TouchDialog(f.key, 12, 1, 1); err != nil {
					t.Fatal(err)
				}
			}
			f.state.TopMessage = 12
			if err := m.markRead(t.Context(), f, func() bool { return true }, f.key, 12); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(f.calls, []string{want}) {
				t.Fatalf("calls: %v", f.calls)
			}
			if name != "chat" {
				// A read chat has no unread mentions left: the @ badge is drawn
				// from this row, and a chat the reader has just read through is
				// not one where something still waits for them.
				if row := actionRow(t, m); row.ReadInbox != 12 || row.Unread != 0 || row.UnreadMentions != 0 {
					t.Fatalf("read row: %+v", row)
				}
			}
		})
	}
}

type arrivingReadRPC struct {
	*dialogActionFake
	callback func()
}

func (f arrivingReadRPC) ChannelsReadHistory(ctx context.Context, req *tg.ChannelsReadHistoryRequest) (bool, error) {
	ok, err := f.dialogActionFake.ChannelsReadHistory(ctx, req)
	f.callback()
	return ok, err
}

func TestReadThroughBoundaries(t *testing.T) {
	for _, name := range []string{"refused", "new arrival", "retired", "cancelled", "opt out", "local placeholder"} {
		t.Run(name, func(t *testing.T) {
			m, f := actionFixture(t, true)
			events, stop := m.hub.Subscribe()
			defer stop()
			active := true
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			f.state.TopMessage = 12
			f.fail = name == "refused"
			id := 12
			if name == "local placeholder" {
				id = synthBase + 4
			}
			if name == "opt out" {
				if err := m.SetGhost(ctx, GhostSettings{HideRead: true}); err != nil {
					t.Fatal(err)
				}
			}
			rpc := arrivingReadRPC{f, func() {
				switch name {
				case "new arrival":
					if err := m.st.TouchDialog(f.key, 13, 5000, 1); err != nil {
						t.Fatal(err)
					}
				case "retired":
					active = false
				case "cancelled":
					cancel()
				}
			}}
			err := m.markRead(ctx, rpc, func() bool { return active }, f.key, id)
			if name == "opt out" || name == "new arrival" {
				if err != nil {
					t.Fatal(err)
				}
			} else if err == nil {
				t.Fatal("unconfirmed read succeeded")
			}
			if name == "retired" && !errors.Is(err, ErrReadOffline) {
				t.Fatal(err)
			}
			if (name == "opt out" || name == "local placeholder") && len(f.calls) != 0 {
				t.Fatalf("unexpected calls: %v", f.calls)
			}
			row := actionRow(t, m)
			if name == "opt out" {
				if row.Unread != 0 || row.ReadInbox != 12 {
					t.Fatalf("local read lost: %+v", row)
				}
				return
			}
			if row.ReadInbox != 10 || row.Unread < 2 {
				t.Fatalf("overwrote unread state: %+v", row)
			}
			select {
			case event := <-events:
				t.Fatalf("stale event: %+v", event)
			default:
			}
		})
	}
}

func TestReadThroughPendingOutgoingPreview(t *testing.T) {
	for _, name := range []string{"normal", "local only", "newer message", "legacy", "legacy with newer message"} {
		t.Run(name, func(t *testing.T) {
			m, f := actionFixture(t, true)
			f.state.TopMessage = 12
			if err := m.st.UpsertMessage(store.Message{PeerKey: f.key, MsgID: 12, Text: "shown"}); err != nil {
				t.Fatal(err)
			}
			pending := m.standInMessage(f.key, 7, "waiting for Telegram", "", "", 0)
			row := actionRow(t, m)
			preview, err := m.st.Messages(f.key, 0, 1)
			if err != nil || len(preview) != 1 || !preview[0].Out || preview[0].MsgID != pending.MsgID || preview[0].Text != "waiting for Telegram" ||
				row.OrderTS != pending.TS || row.TopMessage != 12 || row.ReadInbox != 10 || row.Unread != 2 {
				t.Fatalf("pending preview: %+v, %+v %v", row, preview, err)
			}
			if name == "local only" {
				if err := m.SetGhost(t.Context(), GhostSettings{HideRead: true}); err != nil {
					t.Fatal(err)
				}
			}
			legacy := name == "legacy" || name == "legacy with newer message"
			if legacy {
				row.TopMessage = pending.MsgID
				row.ReadInbox = pending.MsgID
				if err := m.st.UpsertDialog(row); err != nil {
					t.Fatal(err)
				}
			}
			newer := name == "newer message" || name == "legacy with newer message"
			rpc := arrivingReadRPC{f, func() {
				if !newer {
					return
				}
				if err := m.st.UpsertMessage(store.Message{PeerKey: f.key, MsgID: 13, Text: "arrived"}); err != nil {
					t.Fatal(err)
				}
				if err := m.st.TouchDialog(f.key, 13, pending.TS+1, 1); err != nil {
					t.Fatal(err)
				}
			}}
			if err := m.markRead(t.Context(), rpc, func() bool { return true }, f.key, 12); err != nil {
				t.Fatal(err)
			}
			row = actionRow(t, m)
			if newer {
				if row.Unread == 0 || row.ReadInbox == 12 {
					t.Fatalf("new arrival hidden: %+v", row)
				}
				if legacy {
					f.state.TopMessage = 13
					if err := m.markRead(t.Context(), f, func() bool { return true }, f.key, 13); err != nil {
						t.Fatal(err)
					}
					if repaired := actionRow(t, m); repaired.TopMessage != 13 || repaired.ReadInbox != 13 || repaired.Unread != 0 {
						t.Fatalf("repair: %+v", repaired)
					}
				}
			} else if row.TopMessage != 12 || row.ReadInbox != 12 || row.Unread != 0 {
				t.Fatalf("receipt: %+v", row)
			}
			if name == "local only" && len(f.calls) != 0 {
				t.Fatal("unexpected network read")
			}
			got, dropped, err := m.matchStandIn(f.key, pending.Text, pending.TS, 0)
			if err != nil || dropped || got != pending.MsgID {
				t.Fatalf("matched: %d dropped=%t err=%v", got, dropped, err)
			}
			if _, err := m.st.GetMessage(f.key, pending.MsgID); err == nil {
				t.Fatal("placeholder still cached")
			}
			if err := m.st.TouchDialog(f.key, 14, pending.TS+2, 0); err != nil {
				t.Fatal(err)
			}
			if row := actionRow(t, m); row.TopMessage != 14 || row.OrderTS != pending.TS+2 {
				t.Fatalf("confirmed top: %+v", row)
			}
		})
	}
}
