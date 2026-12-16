package tg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	dialogquery "github.com/gotd/td/telegram/query/dialogs"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestInFlightHistoryDoesNotRestoreConfirmedAutoDelete(t *testing.T) {
	for _, route := range []string{"history", "around", "dialogs", "late-proof-history"} {
		t.Run(route, func(t *testing.T) {
			m, st := keepManager(t)
			const key = "channel:9"
			const id = 5
			if err := m.SetKeep(t.Context(), KeepSettings{KeepDeleted: true}); err != nil {
				t.Fatal(err)
			}
			peer := &tg.PeerChannel{ChannelID: 9}
			if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 67}); err != nil {
				t.Fatal(err)
			}
			timed := &tg.Message{ID: id, Date: 1765858750, PeerID: peer, Message: "syntheticexpire", TTLPeriod: 5}
			if route == "late-proof-history" {
				timed.TTLPeriod = 0
			}
			m.cacheMessage(key, timed)
			if err := st.UpsertMessage(store.Message{PeerKey: "channel:10", MsgID: id, Text: "syntheticsibling"}); err != nil {
				t.Fatal(err)
			}
			delayed := *timed
			if route != "around" {
				delayed.TTLPeriod = 0
			}
			received := make(chan struct{})
			release := make(chan struct{})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			block := func(ctx context.Context) error {
				close(received)
				select {
				case <-release:
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			m.client = telegram.NewClient(1, "unused-local-fixture", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
						req, ok := in.(*tg.MessagesGetHistoryRequest)
						if !ok {
							return fmt.Errorf("unexpected synthetic RPC: %T", in)
						}
						input, ok := req.Peer.(*tg.InputPeerChannel)
						if !ok || input.ChannelID != 9 || input.AccessHash != 67 {
							return fmt.Errorf("wrong synthetic history scope")
						}
						if err := block(ctx); err != nil {
							return err
						}
						out.(*tg.MessagesMessagesBox).Messages = &tg.MessagesMessages{Messages: []tg.MessageClass{&delayed}}
						return nil
					}
				}),
			}})
			type result struct {
				rows []store.Message
				err  error
			}
			done := make(chan result, 1)
			go func() {
				var r result
				switch route {
				case "history", "late-proof-history":
					r.rows, r.err = m.History(ctx, key, 0, 50)
				case "around":
					r.rows, r.err = m.HistoryAround(ctx, key, id)
				case "dialogs":
					r.err = m.syncDialogPages(ctx, dialogquery.QueryFunc(func(ctx context.Context, _ dialogquery.Request) (tg.MessagesDialogsClass, error) {
						if err := block(ctx); err != nil {
							return nil, err
						}
						return &tg.MessagesDialogs{
							Dialogs:  []tg.DialogClass{&tg.Dialog{Peer: peer, TopMessage: id}},
							Messages: []tg.MessageClass{&delayed},
						}, nil
					}))
				}
				done <- r
			}()
			select {
			case <-received:
			case <-ctx.Done():
				t.Fatal("synthetic history did not reach its hold point")
			}
			if err := m.onAnyDeleteMessages(ctx, tg.Entities{}, 9, []int{id}); err != nil {
				t.Fatal(err)
			}
			if route == "late-proof-history" {
				kept, err := st.GetMessage(key, id)
				if err != nil || !kept.Deleted {
					t.Fatal("unknown timer did not follow existing opt-in keep")
				}
				timed.TTLPeriod = 5
				m.cacheMessage(key, timed)
			}
			if _, err := st.GetMessage(key, id); !errors.Is(err, sql.ErrNoRows) {
				t.Fatalf("before unblocking, the confirmed exact deletion did not remove the row: %v", err)
			}
			if hits, err := st.SearchPeer("syntheticexpire", key, 5); err != nil || len(hits) != 0 {
				t.Fatalf("before unblocking, the FTS entry remained: count=%d err=%v", len(hits), err)
			}
			sibling, err := st.GetMessage("channel:10", id)
			if err != nil {
				t.Fatal(err)
			}
			close(release)
			var after result
			select {
			case after = <-done:
			case <-ctx.Done():
				t.Fatal("synthetic refill did not finish")
			}
			// The page applies and skips only the row that was removed for its
			// timer. Rejecting the whole page is what one chat's timer used to
			// do to every page in flight; the guarantee under test is the row,
			// not the error.
			if after.err != nil {
				t.Fatalf("%s rejected the whole page instead of skipping the removed row: %v", route, after.err)
			}
			_, msgErr := st.GetMessage(key, id)
			hits, indexErr := st.SearchPeer("syntheticexpire", key, 5)
			siblingAfter, err := st.GetMessage("channel:10", id)
			if err != nil || !reflect.DeepEqual(sibling, siblingAfter) {
				t.Fatalf("unrelated same-ID message changed: %v", err)
			}
			if !errors.Is(msgErr, sql.ErrNoRows) || indexErr != nil || len(hits) != 0 || len(after.rows) != 0 {
				t.Errorf("stale %s restored a confirmed auto-delete: foundRow=%v FTS=%d returned=%d indexErr=%v",
					route, msgErr == nil, len(hits), len(after.rows), indexErr)
			}
		})
	}
}

// An exact refill must not be thrown away because a different chat removed a
// row for its timer. It applies, the unrelated deletion still takes effect, and
// a genuine live miss is still not served from the cache.
func TestUnrelatedTimedDeletionDoesNotDisturbExactRefill(t *testing.T) {
	m, st := keepManager(t)
	const target = "channel:9"
	const anchor = 316
	if err := st.UpsertPeer(store.Peer{Key: target, Kind: store.KindChannel, ID: 9, AccessHash: 67}); err != nil {
		t.Fatal(err)
	}
	for _, row := range []store.Message{
		{PeerKey: target, MsgID: anchor, Text: "synthetic saved anchor"},
		{PeerKey: "channel:10", MsgID: anchor, Text: "synthetic timed message in another chat", AutoDelete: true},
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
	}
	arrived, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	m.state, m.self = StateReady, &Self{ID: 2}
	m.client = telegram.NewClient(1, "unused-local-fixture", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
				req, ok := in.(*tg.MessagesGetHistoryRequest)
				if !ok {
					return fmt.Errorf("unexpected history RPC: %T", in)
				}
				peer, ok := req.Peer.(*tg.InputPeerChannel)
				if !ok || peer.ChannelID != 9 || peer.AccessHash != 67 || req.OffsetID != anchor {
					return fmt.Errorf("incorrect retry scope: %T", req.Peer)
				}
				if calls.Add(1) == 1 {
					close(arrived)
					select {
					case <-release:
					case <-ctx.Done():
						return ctx.Err()
					}
				}
				page := &tg.MessagesMessages{}
				if calls.Load() < 3 {
					page.Messages = []tg.MessageClass{&tg.Message{ID: anchor, PeerID: &tg.PeerChannel{ChannelID: 9},
						Date: 1765858750, Message: "synthetic verified anchor"}}
				}
				out.(*tg.MessagesMessagesBox).Messages = page
				return nil
			}
		}),
	}})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	type exactResult struct {
		rows []store.Message
		err  error
	}
	done := make(chan exactResult, 1)
	go func() {
		rows, err := m.HistoryAround(ctx, target, anchor)
		done <- exactResult{rows: rows, err: err}
	}()
	select {
	case <-arrived:
	case <-ctx.Done():
		t.Fatal("exact request was not held")
	}
	if err := m.onAnyDeleteMessages(ctx, tg.Entities{}, 10, []int{anchor}); err != nil {
		t.Fatal(err)
	}
	close(release)
	select {
	case got := <-done:
		if got.err != nil {
			t.Fatalf("an unrelated timed deletion failed the exact request: %v", got.err)
		}
		if len(got.rows) != 1 || got.rows[0].Text != "synthetic verified anchor" {
			t.Fatalf("the exact reply was not applied: %d rows, err=%v", len(got.rows), got.err)
		}
	case <-ctx.Done():
		t.Fatal("exact request did not return")
	}
	if _, err := st.GetMessage("channel:10", anchor); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("the timed row in the other chat survived its confirmed deletion: %v", err)
	}
	if saved, err := st.GetMessage(target, anchor); err != nil || saved.Text != "synthetic verified anchor" {
		t.Fatalf("the applied exact reply did not refresh this anchor: %+v %v", saved, err)
	}
	if got, err := m.HistoryAround(ctx, target, anchor); err != nil || len(got) != 1 || got[0].Text != "synthetic verified anchor" {
		t.Fatalf("same-scope retry did not yield fresh exact anchor: %d, %v", len(got), err)
	}
	if got, err := m.HistoryAround(ctx, target, anchor); err != nil || len(got) != 0 {
		t.Fatalf("genuine live miss leaked cache: %d, %v", len(got), err)
	}
}

func TestDialogRefillPropagatesCacheWriteFailure(t *testing.T) {
	m, _ := keepManager(t)
	want := errors.New("synthetic cache write refused")
	page := &tg.MessagesDialogs{
		Messages: []tg.MessageClass{
			&tg.Message{ID: 123, PeerID: &tg.PeerChannel{ChannelID: 9}, Message: "synthetic"},
		},
	}
	err := m.cacheDialogsPageUsing(page, func(store.Message) error { return want })
	if !errors.Is(err, want) {
		t.Fatalf("failed cache update reported success: %v", err)
	}
}
