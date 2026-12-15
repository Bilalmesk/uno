package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"

	dialogquery "github.com/gotd/td/telegram/query/dialogs"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func dialogPage(high, low int) *tg.MessagesDialogsSlice {
	page := &tg.MessagesDialogsSlice{}
	for id := high; id >= low; id-- {
		peerID := &tg.PeerChannel{ChannelID: int64(id)}
		page.Dialogs = append(page.Dialogs, &tg.Dialog{Peer: peerID, TopMessage: id})
		page.Chats = append(page.Chats, &tg.Channel{ID: int64(id), AccessHash: 2000 + int64(id), Title: fmt.Sprintf("Channel %d", id)})
		page.Messages = append(page.Messages, &tg.Message{ID: id, PeerID: peerID, Date: 3000 + id, Message: fmt.Sprintf("Preview %d", id)})
	}
	return page
}

func dialogPageManager(t *testing.T) *Manager {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}
}

func TestSyncDialogPagesCachesBeyondFirstHundred(t *testing.T) {
	m := dialogPageManager(t)
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	var calls int
	err := m.syncDialogPages(context.Background(), dialogquery.QueryFunc(func(_ context.Context, req dialogquery.Request) (tg.MessagesDialogsClass, error) {
		calls++
		if req.Limit != 100 {
			t.Fatalf("page size = %d, want 100", req.Limit)
		}
		switch calls {
		case 1:
			if _, ok := req.OffsetPeer.(*tg.InputPeerEmpty); !ok || req.OffsetID != 0 || req.OffsetDate != 0 {
				t.Fatalf("initial request = %+v", req)
			}
			p := dialogPage(103, 4)
			p.Count = 103
			return p, nil
		case 2:
			p, ok := req.OffsetPeer.(*tg.InputPeerChannel)
			if !ok || p.ChannelID != 4 || req.OffsetID != 4 || req.OffsetDate != 3004 {
				t.Fatalf("second request = %+v, peer=%+v", req, req.OffsetPeer)
			}
			select {
			case ev := <-events:
				if ev.Type != "dialogs" {
					t.Fatalf("first event = %s, want dialogs", ev.Type)
				}
			default:
				t.Fatal("first page was not announced before fetching the second")
			}
			pg := dialogPage(3, 3)
			pg.Count = 103
			return pg, nil
		case 3:
			if req.OffsetID != 3 || req.OffsetDate != 3003 {
				t.Fatalf("third request did not advance past the short second page: %+v", req)
			}
			pg := dialogPage(2, 1)
			return &tg.MessagesDialogs{Dialogs: pg.Dialogs, Messages: pg.Messages, Chats: pg.Chats}, nil
		default:
			return nil, errors.New("unexpected extra page")
		}
	}))
	if err != nil {
		t.Fatal(err)
	}
	dlgs, err := m.st.Dialogs()
	if err != nil || len(dlgs) != 103 || dlgs[len(dlgs)-1].PeerKey != "channel:1" {
		t.Fatalf("want 103 dialogs ending in channel:1, got %d: %v", len(dlgs), err)
	}
	p, err := m.st.GetPeer("channel:1")
	if err != nil || p.Title != "Channel 1" || p.AccessHash != 2001 {
		t.Fatalf("last peer = %+v, %v", p, err)
	}
	msgs, err := m.st.Messages("channel:1", 0, 1)
	if err != nil || len(msgs) != 1 || msgs[0].Text != "Preview 1" {
		t.Fatalf("last preview = %+v, %v", msgs, err)
	}
	select {
	case ev := <-events:
		if ev.Type != "dialogs" {
			t.Fatalf("last event = %s, want dialogs", ev.Type)
		}
	default:
		t.Fatal("later pages were not announced")
	}
}

func TestSyncDialogPagesKeepsCachedRowsOnLaterError(t *testing.T) {
	m := dialogPageManager(t)
	failure := errors.New("connection interrupted")
	err := m.syncDialogPages(context.Background(), dialogquery.QueryFunc(func(_ context.Context, req dialogquery.Request) (tg.MessagesDialogsClass, error) {
		if req.OffsetID != 0 {
			return nil, failure
		}
		p := dialogPage(2, 2)
		p.Count = 2
		return p, nil
	}))
	if !errors.Is(err, failure) {
		t.Fatalf("sync error = %v, want %v", err, failure)
	}
	dlgs, err := m.st.Dialogs()
	if err != nil || len(dlgs) != 1 || dlgs[0].PeerKey != "channel:2" {
		t.Fatalf("first page = %+v, %v", dlgs, err)
	}
}

func TestSyncDialogPagesDoesNotCacheAfterCancellation(t *testing.T) {
	m := dialogPageManager(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	err := m.syncDialogPages(ctx, dialogquery.QueryFunc(func(_ context.Context, req dialogquery.Request) (tg.MessagesDialogsClass, error) {
		if req.OffsetID != 0 {
			cancel()
			page := dialogPage(1, 1)
			return &tg.MessagesDialogs{Dialogs: page.Dialogs, Messages: page.Messages, Chats: page.Chats}, nil
		}
		p := dialogPage(2, 2)
		p.Count = 2
		return p, nil
	}))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("sync error = %v, want cancellation", err)
	}
	dlgs, err := m.st.Dialogs()
	if err != nil || len(dlgs) != 1 || dlgs[0].PeerKey != "channel:2" {
		t.Fatalf("expected only first page after cancellation, got %+v, %v", dlgs, err)
	}
}
