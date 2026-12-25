package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

func TestOldestAnchorUsesRawExactHistory(t *testing.T) {
	peer := &tg.PeerChannel{ChannelID: 9}
	for _, tc := range []struct {
		name string
		raw  []tg.MessageClass
		id   int
		kind string
	}{
		{"id-one", []tg.MessageClass{&tg.Message{ID: 1, PeerID: peer, Message: "synthetic first"}}, 1, "candidate"},
		{"sparse-million", []tg.MessageClass{&tg.Message{ID: 8102, PeerID: peer, Message: "synthetic first"}}, 8102, "candidate"},
		{"empty", nil, 0, "unconfirmed"},
		{"typed-nil-peer", []tg.MessageClass{&tg.Message{ID: 1, PeerID: (*tg.PeerChannel)(nil)}}, 0, "unconfirmed"},
		{"zero-id", []tg.MessageClass{&tg.Message{PeerID: peer}}, 0, "unconfirmed"},
		{"deleted-placeholder", []tg.MessageClass{&tg.MessageEmpty{ID: 1}}, 0, "unconfirmed"},
		{"foreign-same-id", []tg.MessageClass{&tg.Message{ID: 1, PeerID: &tg.PeerChannel{ChannelID: 10}}}, 0, "unconfirmed"},
		{"service-only", []tg.MessageClass{&tg.MessageService{ID: 1, PeerID: peer, Action: &tg.MessageActionPinMessage{}}}, 0, "service-boundary"},
		{"migrated-boundary", []tg.MessageClass{&tg.MessageService{ID: 1, PeerID: peer, Action: &tg.MessageActionChannelMigrateFrom{ChatID: 20}}}, 0, "service-boundary"},
		{"oversized-response", []tg.MessageClass{&tg.Message{ID: 1, PeerID: peer}, &tg.Message{ID: 2, PeerID: peer}}, 0, "unconfirmed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, st := keepManager(t)
			const key = "channel:9"
			if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 67}); err != nil {
				t.Fatal(err)
			}
			if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 1, Text: "synthetic stale cache"}); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			calls := 0
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						req, ok := in.(*tg.MessagesGetHistoryRequest)
						if !ok {
							return fmt.Errorf("unexpected RPC (including read receipt): %T", in)
						}
						calls++
						ip, ok := req.Peer.(*tg.InputPeerChannel)
						if !ok || ip.ChannelID != 9 || ip.AccessHash != 67 {
							return errors.New("wrong scope")
						}
						if calls == 1 {
							if req.OffsetID != 1 || req.AddOffset != -1 || req.Limit != 1 || req.MinID != 0 || req.MaxID != 0 {
								return fmt.Errorf("wrong oldest request %+v", req)
							}
							out.(*tg.MessagesMessagesBox).Messages = &tg.MessagesChannelMessages{Messages: tc.raw, Count: 1000000}
							return nil
						}
						if calls != 2 || tc.kind != "candidate" || req.OffsetID != tc.id || req.AddOffset != -20 || req.Limit != 41 {
							return fmt.Errorf("unexpected anchor request %+v", req)
						}
						out.(*tg.MessagesMessagesBox).Messages = &tg.MessagesChannelMessages{Messages: tc.raw, Count: 1000000}
						return nil
					}
				}),
			}})
			result, err := m.DiscoverOldestAnchor(t.Context(), key)
			id, kind := result.ID, result.Kind
			if err != nil || id != tc.id || kind != tc.kind || calls != 1 {
				t.Fatalf("oldest candidate %d/%s calls=%d err=%v", id, kind, calls, err)
			}
			if old, err := st.GetMessage(key, 1); err != nil || old.Text != "synthetic stale cache" {
				t.Fatalf("discovery modified cached body: %+v %v", old, err)
			}
			if kind == "candidate" {
				rows, err := m.RefillOldestAnchor(t.Context(), key, id)
				found := false
				for _, row := range rows {
					found = found || (row.MsgID == id && row.Text == "synthetic first" && row.PeerKey == key)
				}
				if err != nil || !found || calls != 2 {
					t.Fatalf("exact anchor failed: found=%v calls=%d err=%v", found, calls, err)
				}
			}
			t.Logf("OLDEST_SHAPE %s candidate=%d kind=%s RPCs=%d", tc.name, id, kind, calls)
		})
	}
}

func TestOldestAnchorSharesFloodBudgetAndRetirement(t *testing.T) {
	for _, mode := range []string{"long-flood", "cancel-in-rpc", "cancel-before-rpc", "retire-in-rpc"} {
		t.Run(mode, func(t *testing.T) {
			m, st := keepManager(t)
			const key = "channel:9"
			if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 67}); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
			defer cancel()
			calls := 0
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						if _, ok := in.(*tg.MessagesGetHistoryRequest); !ok {
							return fmt.Errorf("unexpected RPC: %T", in)
						}
						calls++
						if mode == "long-flood" {
							return tgerr.New(420, "FLOOD_WAIT_3600")
						}
						if mode == "retire-in-rpc" {
							m.mu.Lock()
							m.vaultScanEpoch++
							m.mu.Unlock()
						} else {
							cancel()
						}
						out.(*tg.MessagesMessagesBox).Messages = &tg.MessagesMessages{Messages: []tg.MessageClass{
							&tg.Message{ID: 1, PeerID: &tg.PeerChannel{ChannelID: 9}},
						}}
						return nil
					}
				}),
			}})
			if mode == "cancel-before-rpc" {
				cancel()
			}
			result, err := m.DiscoverOldestAnchor(ctx, key)
			id := result.ID
			if id != 0 || err == nil {
				t.Fatalf("invalid candidate id=%d err=%v", id, err)
			}
			if mode == "long-flood" {
				var wait *WaitError
				if !errors.As(err, &wait) || calls != 1 {
					t.Fatalf("lost flood budget: calls=%d err=%v", calls, err)
				}
				if saved, ok := st.GetKV(floodKey); !ok || saved == "" {
					t.Fatal("shared pause not persisted")
				}
			} else if mode == "cancel-before-rpc" && calls != 0 || (mode == "cancel-in-rpc" || mode == "retire-in-rpc") && calls != 1 {
				t.Fatalf("cancel made extra RPCs: %d", calls)
			}
			t.Logf("OLDEST_BUDGET %s RPCs=%d", mode, calls)
		})
	}
}

func TestOldestAnchorRefillRetirementAndOfflineNeverUseCache(t *testing.T) {
	for _, mode := range []string{"offline", "retire", "missing"} {
		t.Run(mode, func(t *testing.T) {
			m, st := keepManager(t)
			const key = "channel:9"
			if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 67}); err != nil {
				t.Fatal(err)
			}
			if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 316, Text: "stale cache"}); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			calls := 0
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						req, ok := in.(*tg.MessagesGetHistoryRequest)
						if !ok {
							return fmt.Errorf("unexpected RPC: %T", in)
						}
						calls++
						msgs := []tg.MessageClass{&tg.Message{ID: 316, PeerID: &tg.PeerChannel{ChannelID: 9}, Message: "live copy"}}
						if calls == 2 {
							if req.OffsetID != 316 || req.AddOffset != -20 || req.Limit != 41 {
								return errors.New("wrong refill scope")
							}
							if mode == "missing" {
								msgs = nil
							} else if mode == "retire" {
								m.mu.Lock()
								m.vaultScanEpoch++
								m.mu.Unlock()
							}
						}
						out.(*tg.MessagesMessagesBox).Messages = &tg.MessagesChannelMessages{Messages: msgs}
						return nil
					}
				}),
			}})
			anchor, err := m.DiscoverOldestAnchor(t.Context(), key)
			if err != nil || anchor.ID != 316 {
				t.Fatalf("discovery fixture: %+v %v", anchor, err)
			}
			if mode == "offline" {
				m.mu.Lock()
				m.client = nil
				m.mu.Unlock()
			}
			rows, err := m.RefillOldestAnchor(t.Context(), key, anchor.ID)
			if len(rows) != 0 || (mode == "missing" && err != nil) || (mode != "missing" && err == nil) {
				t.Fatalf("refill leaked cache: rows=%d error=%v", len(rows), err)
			}
			if mode == "offline" && calls != 1 || mode != "offline" && calls != 2 {
				t.Fatalf("unexpected RPC count: %d", calls)
			}
			if row, err := st.GetMessage(key, 316); err != nil || row.Text != "stale cache" {
				t.Fatalf("unverified refill wrote cache: %+v %v", row, err)
			}
		})
	}
}
