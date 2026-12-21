package tg

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/dialogoutcome"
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
	pinLost    error
	failMark   bool
	muteUntil  int
	failNotify bool
	staleMute  bool
	failClear  bool
	failLeave  bool
	history    []*tg.MessagesDeleteHistoryRequest
	// owner is what the live entity read says about who owns the group, and
	// ownerErr makes that read fail.
	owner    bool
	ownerErr error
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
	if f.pinLost != nil {
		// The request went out and the answer never came back. The fake keeps
		// its state, which is what a lost reply looks like from here.
		return false, f.pinLost
	}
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

func (f *dialogActionFake) AccountGetNotifySettings(_ context.Context, req tg.InputNotifyPeerClass) (*tg.PeerNotifySettings, error) {
	f.calls = append(f.calls, "get notify")
	notify, ok := req.(*tg.InputNotifyPeer)
	if !ok {
		f.t.Fatalf("notify target = %T", req)
	}
	f.match(notify.Peer)
	if f.failNotify {
		return nil, errors.New("synthetic notify read failure")
	}
	settings := &tg.PeerNotifySettings{}
	settings.SetMuteUntil(f.muteUntil)
	return settings, nil
}

func (f *dialogActionFake) AccountUpdateNotifySettings(_ context.Context, req *tg.AccountUpdateNotifySettingsRequest) (bool, error) {
	f.calls = append(f.calls, "set notify")
	notify, ok := req.Peer.(*tg.InputNotifyPeer)
	if !ok {
		f.t.Fatalf("notify target = %T", req.Peer)
	}
	f.match(notify.Peer)
	if f.failNotify {
		return false, errors.New("synthetic notify failure")
	}
	until, ok := req.Settings.GetMuteUntil()
	if !ok {
		f.t.Fatalf("mute_until not sent: %+v", req.Settings)
	}
	silent, _ := req.Settings.GetSilent()
	if silent != (until > 0) {
		f.t.Fatalf("silent=%v with mute_until=%d", silent, until)
	}
	if !f.staleMute {
		f.muteUntil = until
	}
	return true, nil
}

func (f *dialogActionFake) MessagesDeleteHistory(_ context.Context, req *tg.MessagesDeleteHistoryRequest) (*tg.MessagesAffectedHistory, error) {
	f.calls = append(f.calls, "delete history")
	f.match(req.Peer)
	if req.Revoke == req.JustClear {
		f.t.Fatalf("revoke=%v just_clear=%v; want one of the two", req.Revoke, req.JustClear)
	}
	f.history = append(f.history, req)
	if f.failClear {
		return nil, errors.New("synthetic clear failure")
	}
	return &tg.MessagesAffectedHistory{}, nil
}

func (f *dialogActionFake) ChannelsDeleteHistory(_ context.Context, req *tg.ChannelsDeleteHistoryRequest) (tg.UpdatesClass, error) {
	f.calls = append(f.calls, "delete channel history")
	ch := req.Channel.(*tg.InputChannel)
	f.match(&tg.InputPeerChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash})
	if ch.AccessHash != 99 || req.ForEveryone {
		f.t.Fatalf("channel history request = %+v", req)
	}
	if f.failClear {
		return nil, errors.New("synthetic clear failure")
	}
	return &tg.Updates{}, nil
}

func (f *dialogActionFake) MessagesDeleteChatUser(_ context.Context, req *tg.MessagesDeleteChatUserRequest) (tg.UpdatesClass, error) {
	f.calls = append(f.calls, "delete chat user")
	if req.ChatID != 4 || req.RevokeHistory {
		f.t.Fatalf("delete chat user request = %+v", req)
	}
	if _, ok := req.UserID.(*tg.InputUserSelf); !ok {
		f.t.Fatalf("delete user = %T, want InputUserSelf", req.UserID)
	}
	if f.failLeave {
		return nil, errors.New("synthetic delete failure")
	}
	return &tg.Updates{}, nil
}

func (f *dialogActionFake) ChannelsGetChannels(_ context.Context, in []tg.InputChannelClass) (tg.MessagesChatsClass, error) {
	f.calls = append(f.calls, "get channels")
	if f.ownerErr != nil {
		return nil, f.ownerErr
	}
	ch, ok := in[0].(*tg.InputChannel)
	if !ok {
		f.t.Fatalf("get channels target = %T", in[0])
	}
	return &tg.MessagesChats{Chats: []tg.ChatClass{&tg.Channel{ID: ch.ChannelID, Creator: f.owner}}}, nil
}

func (f *dialogActionFake) MessagesGetChats(_ context.Context, ids []int64) (tg.MessagesChatsClass, error) {
	f.calls = append(f.calls, "get chats")
	if f.ownerErr != nil {
		return nil, f.ownerErr
	}
	if len(ids) != 1 {
		f.t.Fatalf("get chats ids = %v", ids)
	}
	return &tg.MessagesChats{Chats: []tg.ChatClass{&tg.Chat{ID: ids[0], Creator: f.owner}}}, nil
}

func (f *dialogActionFake) ChannelsLeaveChannel(_ context.Context, channel tg.InputChannelClass) (tg.UpdatesClass, error) {
	f.calls = append(f.calls, "leave channel")
	ch := channel.(*tg.InputChannel)
	f.match(&tg.InputPeerChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash})
	if ch.AccessHash != 99 {
		f.t.Fatalf("leave channel = %+v", ch)
	}
	if f.failLeave {
		return nil, errors.New("synthetic leave failure")
	}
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

func TestDialogMuteUsesTelegramNotifySettingsAndConfirmValue(t *testing.T) {
	m, f := actionFixture(t, false)
	if err := m.actOnDialog(t.Context(), f, f.key, DialogMute); err != nil {
		t.Fatal(err)
	}
	row := actionRow(t, m)
	if row.MuteUntil == nil || *row.MuteUntil != 2147483647 {
		t.Fatalf("mute not cached from Telegram reply: %+v", row)
	}
	if want := []string{"set notify", "get notify"}; !reflect.DeepEqual(f.calls, want) {
		t.Fatalf("calls = %v, want %v", f.calls, want)
	}
	f.calls = nil
	if err := m.actOnDialog(t.Context(), f, f.key, DialogUnmute); err != nil {
		t.Fatal(err)
	}
	row = actionRow(t, m)
	if row.MuteUntil == nil || *row.MuteUntil != 0 {
		t.Fatalf("unmute left the old timestamp: %+v", row)
	}

	// A server that rejects or does not persist the change must not be reported
	// as success or silently alter the cache.
	before := *row.MuteUntil
	f.calls = nil
	f.failNotify = true
	if err := m.actOnDialog(t.Context(), f, f.key, DialogMute); err == nil {
		t.Fatal("mute reported success without a confirmed reply")
	}
	if row := actionRow(t, m); row.MuteUntil == nil || *row.MuteUntil != before {
		t.Fatalf("cache changed after a failed mute: %+v", row)
	}
	f.failNotify = false
	f.muteUntil, f.staleMute = 0, true // update says ok, but the follow-up read still shows unmuted
	if err := m.actOnDialog(t.Context(), f, f.key, DialogMute); err == nil {
		t.Fatal("mute reported success while Telegram still reported unmuted")
	}
}

func TestDialogClearHistoryCallsMatchingApiAndClearsCache(t *testing.T) {
	for _, channel := range []bool{false, true} {
		m, f := actionFixture(t, channel)
		if err := m.actOnDialog(t.Context(), f, f.key, DialogClear); err != nil {
			t.Fatal(err)
		}
		if row := actionRow(t, m); row.TopMessage != 0 || row.Unread != 0 || len(f.calls) != 1 {
			t.Fatalf("channel=%v: cache=%+v calls=%v", channel, row, f.calls)
		}
		if msgs, _ := m.st.Messages(f.key, 0, 10); len(msgs) != 0 {
			t.Fatalf("channel=%v: messages survived the clear: %+v", channel, msgs)
		}
		// The server refusing the call leaves the cache untouched.
		m2, f2 := actionFixture(t, channel)
		if err := m2.st.UpsertMessage(store.Message{PeerKey: f2.key, MsgID: 7, Text: "kept"}); err != nil {
			t.Fatal(err)
		}
		f2.failClear = true
		if err := m2.actOnDialog(t.Context(), f2, f2.key, DialogClear); err == nil {
			t.Fatal("clear reported success after a refusal")
		}
		if row := actionRow(t, m2); row.TopMessage != 12 {
			t.Fatalf("channel=%v: clear changed the cache despite the error: %+v", channel, row)
		}
		if msgs, _ := m2.st.Messages(f2.key, 0, 10); len(msgs) != 1 || msgs[0].Text != "kept" {
			t.Fatalf("channel=%v: messages vanished after a failed clear: %+v", channel, msgs)
		}
	}
}

func TestDialogDeleteAndLeaveUseTheRightRpcAndDropOnlyConfirmedDialogs(t *testing.T) {
	// Private users: messages.deleteHistory with just_clear, never revoke.
	// Deleting a chat from the list is a change to this account; revoking would
	// delete the other person's copy, which the row does not say.
	m, f := actionFixture(t, false)
	if err := m.actOnDialog(t.Context(), f, f.key, DialogDelete); err != nil {
		t.Fatal(err)
	}
	if want := []string{"delete history"}; !reflect.DeepEqual(f.calls, want) {
		t.Fatalf("user delete calls = %v, want %v", f.calls, want)
	}
	if len(f.history) != 1 {
		t.Fatalf("delete history requests = %d, want 1", len(f.history))
	}
	if last := f.history[0]; last.Revoke || !last.JustClear {
		t.Fatalf("delete chat sent revoke=%v just_clear=%v; want just_clear only", last.Revoke, last.JustClear)
	}
	if rows, err := m.st.Dialogs(); err != nil || len(rows) != 0 {
		t.Fatalf("user dialog survived delete: %+v %v", rows, err)
	}
	// A refused clear keeps the dialog, and the row checks the call as well as
	// the error: a fresh fixture, because reusing the store the successful
	// delete emptied would refuse the action before any RPC and the row would
	// pass without ever testing the refusal.
	m2, f2 := actionFixture(t, false)
	f2.failClear = true
	if err := m2.actOnDialog(t.Context(), f2, f2.key, DialogDelete); err == nil {
		t.Fatal("delete reported success after failure")
	}
	if want := []string{"delete history"}; !reflect.DeepEqual(f2.calls, want) {
		t.Fatalf("a refused delete did not ask Telegram: %v", f2.calls)
	}
	if rows, _ := m2.st.Dialogs(); len(rows) != 1 {
		t.Fatalf("failed delete still dropped the dialog: %+v", rows)
	}

	// Channels: channels.leaveChannel.
	mc, fc := actionFixture(t, true)
	if err := mc.actOnDialog(t.Context(), fc, fc.key, DialogDelete); err != nil {
		t.Fatal(err)
	}
	// The leave is followed by the clear Telegram's own clients issue, so the
	// account does not keep a left channel's history.
	if want := []string{"get channels", "leave channel", "delete channel history"}; !reflect.DeepEqual(fc.calls, want) {
		t.Fatalf("channel delete calls = %v, want %v", fc.calls, want)
	}
	if rows, _ := mc.st.Dialogs(); len(rows) != 0 {
		t.Fatalf("channel dialog survived leave: %+v", rows)
	}
	// A failed leave issues no clear and keeps the dialog. A fresh fixture,
	// because the store and the cached ownership are part of what the first
	// case left behind.
	mc2, fc2 := actionFixture(t, true)
	fc2.failLeave = true
	if err := mc2.actOnDialog(t.Context(), fc2, fc2.key, DialogDelete); err == nil {
		t.Fatal("leave reported success after failure")
	}
	if want := []string{"get channels", "leave channel"}; !reflect.DeepEqual(fc2.calls, want) {
		t.Fatalf("a failed leave still asked to clear the history: %v", fc2.calls)
	}
	if rows, _ := mc2.st.Dialogs(); len(rows) != 1 {
		t.Fatalf("failed leave still dropped the dialog: %+v", rows)
	}

	// A refused clear comes after the leave has already happened. It must not
	// turn that leave into a reported failure, and it must not keep the dialog:
	// the reader asked to leave, and they left.
	mc3, fc3 := actionFixture(t, true)
	fc3.failClear = true
	if err := mc3.actOnDialog(t.Context(), fc3, fc3.key, DialogDelete); err != nil {
		t.Fatalf("a refused history clear failed the leave: %v", err)
	}
	if want := []string{"get channels", "leave channel", "delete channel history"}; !reflect.DeepEqual(fc3.calls, want) {
		t.Fatalf("channel delete with a refused clear = %v, want %v", fc3.calls, want)
	}
	if rows, _ := mc3.st.Dialogs(); len(rows) != 0 {
		t.Fatalf("a refused clear kept the left channel: %+v", rows)
	}

	// The person clicks Leave, not Delete: the channel calls must be tied to
	// that visible action and not only to the delete one that shares them.
	ml, fl := actionFixture(t, true)
	if err := ml.actOnDialog(t.Context(), fl, fl.key, DialogLeave); err != nil {
		t.Fatalf("leaving a channel failed: %v", err)
	}
	if want := []string{"get channels", "leave channel", "delete channel history"}; !reflect.DeepEqual(fl.calls, want) {
		t.Fatalf("channel leave calls = %v, want %v", fl.calls, want)
	}
	if rows, _ := ml.st.Dialogs(); len(rows) != 0 {
		t.Fatalf("a left channel survived: %+v", rows)
	}

	// Basic groups: remove this account with deleteChatUser, then deleteHistory.
	dir := t.TempDir()
	mg := dialogPageManager(t)
	if err := mg.st.UpsertPeer(store.Peer{Key: "chat:4", ID: 4, Kind: store.KindChat}); err != nil {
		t.Fatal(err)
	}
	if err := mg.st.UpsertDialog(store.Dialog{PeerKey: "chat:4"}); err != nil {
		t.Fatal(err)
	}
	fg := &dialogActionFake{t: t, key: "chat:4"}
	if err := mg.actOnDialog(t.Context(), fg, "chat:4", DialogDelete); err != nil {
		t.Fatal(err)
	}
	if want := []string{"get chats", "delete chat user", "delete history"}; !reflect.DeepEqual(fg.calls, want) {
		t.Fatalf("group delete calls = %v, want %v", fg.calls, want)
	}
	if rows, _ := mg.st.Dialogs(); len(rows) != 0 {
		t.Fatalf("group dialog survived delete: %+v", rows)
	}
	_ = dir

	// Saved Messages cannot be deleted.
	ms := dialogPageManager(t)
	if err := ms.st.UpsertPeer(store.Peer{Key: "user:30", ID: 30, Kind: store.KindUser, Self: true}); err != nil {
		t.Fatal(err)
	}
	if err := ms.st.UpsertDialog(store.Dialog{PeerKey: "user:30"}); err != nil {
		t.Fatal(err)
	}
	fs := &dialogActionFake{t: t, key: "user:30"}
	if err := ms.actOnDialog(t.Context(), fs, "user:30", DialogDelete); err == nil {
		t.Fatal("Saved Messages was deleted")
	}
	if rows, _ := ms.st.Dialogs(); len(rows) != 1 {
		t.Fatalf("Saved Messages was dropped: %+v", rows)
	}
}

// The owner of a group or channel cannot leave it: Telegram would appoint an
// admin or leave it without an owner. The decision is made from the live entity
// read, so a cached flag that is missing after an upgrade does not let an owner
// walk out, and a check that cannot be made stops the action.
func TestDialogLeaveRefusesAGroupTheAccountOwns(t *testing.T) {
	cases := []struct {
		name   string
		peer   store.Peer
		want   string
		owner  bool
		read   string
		cached bool
	}{
		{name: "basic group, live read says owner", peer: store.Peer{Key: "chat:4", ID: 4, Kind: store.KindChat}, want: "You own this group", owner: true, read: "get chats"},
		{name: "megagroup, live read says owner", peer: store.Peer{Key: "channel:4", ID: 4, Kind: store.KindChannel, AccessHash: 99, Group: true}, want: "You own this group", owner: true, read: "get channels"},
		{name: "broadcast channel, live read says owner", peer: store.Peer{Key: "channel:4", ID: 4, Kind: store.KindChannel, AccessHash: 99}, want: "You own this channel", owner: true, read: "get channels"},
		// A stale cache after an upgrade: the column says zero, the live read
		// says this account owns it. The refusal has to come from the read.
		{name: "cached flag missing, live read says owner", peer: store.Peer{Key: "chat:4", ID: 4, Kind: store.KindChat, Creator: false}, want: "You own this group", owner: true, read: "get chats"},
		// The cached flag alone is enough to refuse, with no read at all.
		{name: "cached flag says owner", peer: store.Peer{Key: "channel:4", ID: 4, Kind: store.KindChannel, AccessHash: 99, Creator: true}, want: "You own this channel", owner: false, cached: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := dialogPageManager(t)
			if err := m.st.UpsertPeer(tc.peer); err != nil {
				t.Fatal(err)
			}
			if err := m.st.UpsertDialog(store.Dialog{PeerKey: tc.peer.Key}); err != nil {
				t.Fatal(err)
			}
			for _, action := range []DialogAction{DialogLeave, DialogDelete} {
				f := &dialogActionFake{t: t, key: tc.peer.Key, owner: tc.owner}
				err := m.actOnDialog(t.Context(), f, tc.peer.Key, action)
				if err == nil {
					t.Fatalf("%s was allowed on an owned chat", action)
				}
				if !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), "Appoint another admin first") {
					t.Fatalf("%s refusal = %q; want it to name the ownership and the fix", action, err)
				}
				want := []string{tc.read}
				if tc.cached {
					want = nil
				}
				if !reflect.DeepEqual(f.calls, want) {
					t.Fatalf("%s calls = %v; want %v and no leave", action, f.calls, want)
				}
			}
			if rows, err := m.st.Dialogs(); err != nil || len(rows) != 1 {
				t.Fatalf("refused leave changed the cache: %+v %v", rows, err)
			}
		})
	}

	// A plain member leaves: the live read says the account does not own it.
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "chat:4", ID: 4, Kind: store.KindChat}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: "chat:4"}); err != nil {
		t.Fatal(err)
	}
	f := &dialogActionFake{t: t, key: "chat:4", owner: false}
	if err := m.actOnDialog(t.Context(), f, "chat:4", DialogLeave); err != nil {
		t.Fatalf("a plain member could not leave: %v", err)
	}
	if want := []string{"get chats", "delete chat user", "delete history"}; !reflect.DeepEqual(f.calls, want) {
		t.Fatalf("leave calls = %v, want %v", f.calls, want)
	}

	// And when the check cannot be made, nothing is left.
	m2 := dialogPageManager(t)
	if err := m2.st.UpsertPeer(store.Peer{Key: "channel:4", ID: 4, Kind: store.KindChannel, AccessHash: 99, Group: true}); err != nil {
		t.Fatal(err)
	}
	if err := m2.st.UpsertDialog(store.Dialog{PeerKey: "channel:4"}); err != nil {
		t.Fatal(err)
	}
	f2 := &dialogActionFake{t: t, key: "channel:4", ownerErr: errors.New("synthetic read failure")}
	err := m2.actOnDialog(t.Context(), f2, "channel:4", DialogLeave)
	if err == nil || !strings.Contains(err.Error(), "could not check who owns this chat") {
		t.Fatalf("an unreadable ownership check = %v; want a refusal", err)
	}
	if want := []string{"get channels"}; !reflect.DeepEqual(f2.calls, want) {
		t.Fatalf("failed check calls = %v; want %v and no leave", f2.calls, want)
	}
	if rows, err := m2.st.Dialogs(); err != nil || len(rows) != 1 {
		t.Fatalf("a failed ownership check changed the cache: %+v %v", rows, err)
	}
}

// A reply that never arrives is not a refusal. The request went out, Telegram
// may have applied it, and the person must be told that rather than that
// nothing happened - and the mutation is never sent twice.
func TestPinWithALostReplyIsUncertainNotRefused(t *testing.T) {
	m, f := actionFixture(t, false)
	f.pinLost = errors.New("read tcp 127.0.0.1: connection reset by peer")
	err := m.ActOnDialog(context.Background(), f.key, DialogUnpin)
	outcome, ok := dialogoutcome.Of(err)
	if !ok {
		t.Fatalf("a lost reply carried no outcome: %v", err)
	}
	if outcome.Outcome != dialogoutcome.Unverified {
		t.Fatalf("outcome = %q, want %q", outcome.Outcome, dialogoutcome.Unverified)
	}
	pins := 0
	for _, call := range f.calls {
		if call == "set pin" {
			pins++
		}
	}
	if pins != 1 {
		t.Fatalf("the pin was sent %d times; a lost reply must never be retried", pins)
	}
}

// A named Telegram refusal is an answer, and stays a refusal with its reason.
func TestPinRefusedByTelegramKeepsItsReason(t *testing.T) {
	m, f := actionFixture(t, false)
	f.pinLost = tgerr.New(400, "PINNED_DIALOGS_TOO_MUCH")
	err := m.ActOnDialog(context.Background(), f.key, DialogUnpin)
	outcome, ok := dialogoutcome.Of(err)
	if !ok || outcome.Outcome != dialogoutcome.Refused {
		t.Fatalf("outcome = %v (%v), want %q", outcome, ok, dialogoutcome.Refused)
	}
	if outcome.Reason != dialogoutcome.ReasonPinLimit {
		t.Fatalf("reason = %q, want %q", outcome.Reason, dialogoutcome.ReasonPinLimit)
	}
}
