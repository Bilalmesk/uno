package tg

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type dialogActionFake struct {
	t          *testing.T
	key        string
	state      tg.Dialog
	calls      []string
	fail       bool
	wrongPeer  bool
	cancel     context.CancelFunc
	onRefresh  func()
	refreshErr bool
	stalePin   bool
	failMark   bool
}

func (f *dialogActionFake) match(p tg.InputPeerClass) {
	f.t.Helper()
	if got := folderPeerKey(p, 0); got != f.key {
		f.t.Fatalf("got target %q; want %q", got, f.key)
	}
}

func (f *dialogActionFake) MessagesGetPeerDialogs(_ context.Context, p []tg.InputDialogPeerClass) (*tg.MessagesPeerDialogs, error) {
	f.calls = append(f.calls, "lookup")
	if len(p) != 1 {
		f.t.Fatalf("requested %d peers", len(p))
	}
	f.match(p[0].(*tg.InputDialogPeer).Peer)
	if f.cancel != nil {
		f.cancel()
	}
	if f.wrongPeer {
		return &tg.MessagesPeerDialogs{Dialogs: []tg.DialogClass{&tg.Dialog{Peer: &tg.PeerChat{ChatID: 4}, TopMessage: 99, UnreadCount: 1}}}, nil
	}
	if len(f.calls) > 1 {
		if f.refreshErr {
			return nil, errors.New("synthetic refresh timeout")
		}
		if f.onRefresh != nil {
			f.onRefresh()
		}
	}
	copy := f.state
	return &tg.MessagesPeerDialogs{Dialogs: []tg.DialogClass{&copy}}, nil
}

func (f *dialogActionFake) MessagesReadHistory(_ context.Context, req *tg.MessagesReadHistoryRequest) (*tg.MessagesAffectedMessages, error) {
	f.calls = append(f.calls, "read")
	f.match(req.Peer)
	if req.MaxID != f.state.TopMessage || req.MaxID <= 0 {
		f.t.Fatalf("bad read marker %d", req.MaxID)
	}
	if f.fail {
		return nil, errors.New("synthetic read failure")
	}
	f.state.ReadInboxMaxID, f.state.UnreadCount = req.MaxID, 0
	return &tg.MessagesAffectedMessages{}, nil
}

func (f *dialogActionFake) ChannelsReadHistory(_ context.Context, req *tg.ChannelsReadHistoryRequest) (bool, error) {
	f.calls = append(f.calls, "read channel")
	ch := req.Channel.(*tg.InputChannel)
	f.match(&tg.InputPeerChannel{ChannelID: ch.ChannelID})
	if ch.AccessHash != 99 || req.MaxID != f.state.TopMessage || req.MaxID <= 0 {
		f.t.Fatalf("bad channel or read marker %+v", req)
	}
	if f.fail {
		return false, nil
	}
	f.state.ReadInboxMaxID, f.state.UnreadCount = req.MaxID, 0
	return true, nil
}

func (f *dialogActionFake) MessagesMarkDialogUnread(_ context.Context, req *tg.MessagesMarkDialogUnreadRequest) (bool, error) {
	f.calls = append(f.calls, "set unread mark")
	f.match(req.Peer.(*tg.InputDialogPeer).Peer)
	if f.fail || f.failMark {
		return false, nil
	}
	f.state.UnreadMark = req.Unread
	return true, nil
}

func (f *dialogActionFake) MessagesToggleDialogPin(_ context.Context, req *tg.MessagesToggleDialogPinRequest) (bool, error) {
	f.calls = append(f.calls, "set pin")
	f.match(req.Peer.(*tg.InputDialogPeer).Peer)
	if f.fail {
		return false, nil
	}
	if !f.stalePin {
		f.state.Pinned = req.Pinned
	}
	return true, nil
}

func (f *dialogActionFake) FoldersEditPeerFolders(_ context.Context, req []tg.InputFolderPeer) (tg.UpdatesClass, error) {
	f.calls = append(f.calls, "move")
	if len(req) != 1 {
		f.t.Fatalf("updated %d peers", len(req))
	}
	f.match(req[0].Peer)
	if f.fail {
		return nil, errors.New("synthetic move failure")
	}
	f.state.FolderID, f.state.Pinned = req[0].FolderID, false
	return &tg.Updates{}, nil
}

func actionFixture(t *testing.T, channel bool) (*Manager, *dialogActionFake) {
	t.Helper()
	m := dialogPageManager(t)
	key, kind, peer := "user:4", store.KindUser, tg.PeerClass(&tg.PeerUser{UserID: 4})
	if channel {
		key, kind, peer = "channel:4", store.KindChannel, &tg.PeerChannel{ChannelID: 4}
	}
	if err := m.st.UpsertPeer(store.Peer{Key: key, ID: 4, Kind: kind, AccessHash: 99}); err != nil {
		t.Fatal(err)
	}
	mute := int64(12345)
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: key, Unread: 2, UnreadMentions: 3, MuteUntil: &mute, ReadInbox: 10, TopMessage: 12, Pinned: true}); err != nil {
		t.Fatal(err)
	}
	return m, &dialogActionFake{t: t, key: key, state: tg.Dialog{Peer: peer, TopMessage: 18, UnreadCount: 4, ReadInboxMaxID: 10, Pinned: true}}
}

func actionRow(t *testing.T, m *Manager) store.Dialog {
	t.Helper()
	rows, err := m.st.Dialogs()
	if err != nil || len(rows) != 1 {
		t.Fatalf("dialog rows: %+v, %v", rows, err)
	}
	return rows[0]
}

func TestDialogActionReadsExactPositiveServerHistory(t *testing.T) {
	for _, name := range []string{"read", "read channel"} {
		t.Run(name, func(t *testing.T) {
			m, f := actionFixture(t, name == "read channel")
			f.state.UnreadMark = true
			if err := m.actOnDialog(t.Context(), f, f.key, DialogMarkRead); err != nil {
				t.Fatal(err)
			}
			if want := []string{"lookup", name, "set unread mark", "lookup"}; !reflect.DeepEqual(f.calls, want) {
				t.Fatalf("calls: %v; want %v", f.calls, want)
			}
			row := actionRow(t, m)
			if row.ReadInbox != 18 || row.Unread != 0 || row.UnreadMark || !row.Pinned || row.UnreadMentions != 3 || row.MuteUntil == nil || *row.MuteUntil != 12345 {
				t.Fatalf("read changed wrong fields: %+v", row)
			}
		})
	}
}

func TestDialogActionMarkArchiveAndPinOnlyChangeTargetMetadata(t *testing.T) {
	m, f := actionFixture(t, false)
	if err := m.st.ReplaceChatFolders(store.ChatFolders{Filters: []store.ChatFolder{{ID: 2, Title: "Personal", Pinned: []string{f.key}}}}); err != nil {
		t.Fatal(err)
	}
	for _, a := range []DialogAction{DialogMarkUnread, DialogArchive, DialogPin, DialogUnpin, DialogUnarchive} {
		if err := m.actOnDialog(t.Context(), f, f.key, a); err != nil {
			t.Fatalf("%s: %v", a, err)
		}
		row := actionRow(t, m)
		if !row.UnreadMark || row.Pinned != f.state.Pinned || row.Folder != f.state.FolderID || row.Unread != 2 || row.ReadInbox != 10 || row.UnreadMentions != 3 || row.MuteUntil == nil || *row.MuteUntil != 12345 {
			t.Fatalf("%s changed wrong fields: %+v", a, row)
		}
	}
	folders, err := m.st.ChatFolders()
	if err != nil || len(folders.Filters) != 1 || !reflect.DeepEqual(folders.Filters[0].Pinned, []string{f.key}) {
		t.Fatalf("modified custom Telegram folders: %+v %v", folders, err)
	}
}

func TestDialogActionsNeverFabricateReadOrApplyUnconfirmedChange(t *testing.T) {
	for _, variant := range []string{"missing", "wrong peer", "zero max", "canceled", "bad ack", "offline"} {
		t.Run(variant, func(t *testing.T) {
			m, f := actionFixture(t, false)
			var rpc dialogActionRPC = f
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			key := f.key
			switch variant {
			case "missing":
				key = "user:5"
			case "wrong peer":
				f.wrongPeer = true
			case "zero max":
				f.state.TopMessage = 0
			case "canceled":
				f.cancel = cancel
			case "bad ack":
				f.fail = true
			case "offline":
				rpc = nil
			}
			if err := m.actOnDialog(ctx, rpc, key, DialogMarkRead); err == nil {
				t.Fatal("action must fail")
			}
			row := actionRow(t, m)
			if row.Unread != 2 || row.ReadInbox != 10 || len(f.calls) > 1 && variant != "bad ack" {
				t.Fatalf("mutated or called unexpectedly: %+v, %v", row, f.calls)
			}
		})
	}
	m, f := actionFixture(t, false)
	f.fail = true
	if err := m.actOnDialog(t.Context(), f, f.key, DialogUnpin); err == nil {
		t.Fatal("accepted false pin reply")
	}
	if !actionRow(t, m).Pinned {
		t.Fatal("cached pin changed without confirmation")
	}
}

func TestDialogActionGhostAndConcurrentMessage(t *testing.T) {
	t.Run("ghost goes local without a lookup or receipt", func(t *testing.T) {
		m, f := actionFixture(t, false)
		if err := m.SetGhost(t.Context(), GhostSettings{HideRead: true}); err != nil {
			t.Fatal(err)
		}
		if err := m.actOnDialog(t.Context(), f, f.key, DialogMarkRead); err != nil {
			t.Fatal(err)
		}
		if row := actionRow(t, m); row.Unread != 0 || row.ReadInbox != 12 || len(f.calls) > 0 {
			t.Fatalf("not local: %+v %v", row, f.calls)
		}
	})
	t.Run("new arrivals are not zeroed by an older reply", func(t *testing.T) {
		m, f := actionFixture(t, false)
		f.onRefresh = func() {
			if err := m.st.TouchDialog(f.key, 19, 999, 1); err != nil {
				t.Fatal(err)
			}
		}
		if err := m.actOnDialog(t.Context(), f, f.key, DialogMarkRead); err != nil {
			t.Fatal(err)
		}
		if row := actionRow(t, m); row.Unread < 1 || row.TopMessage != 19 || row.ReadInbox != 18 {
			t.Fatalf("used stale unread state: %+v", row)
		}
	})
}

func TestDialogActionDoesNotPromiseAnUnconfirmedSuccessfulPin(t *testing.T) {
	for _, refreshErr := range []bool{true, false} {
		m, f := actionFixture(t, false)
		f.refreshErr, f.stalePin = refreshErr, !refreshErr
		if err := m.actOnDialog(t.Context(), f, f.key, DialogUnpin); err == nil {
			t.Fatal("asserted success despite an unavailable or stale post-action snapshot")
		}
		if !actionRow(t, m).Pinned {
			t.Fatal("changed the cache without a matching server state")
		}
	}
}

func TestDialogActionRefreshesAfterPartialRead(t *testing.T) {
	m, f := actionFixture(t, false)
	f.state.UnreadMark, f.failMark = true, true
	if err := m.actOnDialog(t.Context(), f, f.key, DialogMarkRead); err == nil {
		t.Fatal("reported total success despite failed manual unread clear")
	}
	row := actionRow(t, m)
	if row.ReadInbox != 18 || row.Unread != 0 || !row.UnreadMark || len(f.calls) != 4 || f.calls[3] != "lookup" {
		t.Fatalf("did not reflect confirmed partial success: %+v calls %v", row, f.calls)
	}
}
