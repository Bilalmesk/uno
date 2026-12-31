package tg

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

type actionReplyFake struct {
	t        *testing.T
	calls    int
	after    func()
	fail     bool
	unlinked bool
	options  ForwardOptions
}

func (f *actionReplyFake) MessagesForwardMessages(_ context.Context, r *tg.MessagesForwardMessagesRequest) (tg.UpdatesClass, error) {
	f.calls++
	if folderPeerKey(r.FromPeer, 0) != "user:4" || folderPeerKey(r.ToPeer, 0) != "channel:7" || !slices.Equal(r.ID, []int{11, 12}) || len(r.RandomID) != 2 || r.RandomID[0] == r.RandomID[1] || r.DropAuthor != f.options.DropAuthor || r.DropMediaCaptions != f.options.DropMediaCaptions || r.Silent != f.options.Silent {
		f.t.Fatalf("wrong forward request: %+v", r)
	}
	if f.fail {
		return nil, errors.New("synthetic refusal")
	}
	f.after()
	post := func(peer int64, id int) *tg.UpdateNewChannelMessage {
		return &tg.UpdateNewChannelMessage{Message: &tg.Message{ID: id, Date: 500 + id, PeerID: &tg.PeerChannel{ChannelID: peer}, Message: "post", Post: true}}
	}
	if f.unlinked {
		return &tg.Updates{Updates: []tg.UpdateClass{post(7, 43), post(7, 44), &tg.UpdateMessageID{RandomID: r.RandomID[0], ID: 43}}}, nil
	}
	return &tg.UpdatesCombined{Updates: []tg.UpdateClass{
		&tg.UpdateNewMessage{Message: &tg.Message{ID: 99, PeerID: &tg.PeerUser{UserID: 4}, Message: "unrelated"}},
		post(7, 44), post(7, 45), post(7, 43), post(8, 43),
		&tg.UpdateMessageID{RandomID: r.RandomID[1], ID: 44}, &tg.UpdateMessageID{RandomID: r.RandomID[0], ID: 43},
	}, Users: []tg.UserClass{&tg.User{ID: 75, FirstName: "Forward source"}}}, nil
}

func (f *actionReplyFake) MessagesEditMessage(_ context.Context, r *tg.MessagesEditMessageRequest) (tg.UpdatesClass, error) {
	f.calls++
	text, set := r.GetMessage()
	if text != "new" || !set || r.ID != 11 {
		f.t.Fatalf("edit=%+v", r)
	}
	if f.after != nil {
		f.after()
	}
	updates := []tg.UpdateClass{&tg.UpdateNewMessage{Message: &tg.Message{ID: 81, PeerID: &tg.PeerUser{UserID: 4}, Message: "not an edit"}},
		&tg.UpdateEditChannelMessage{Message: &tg.Message{ID: 11, PeerID: &tg.PeerChannel{ChannelID: 6}, Message: "not this channel"}}}
	if !f.fail {
		msg := &tg.Message{ID: 11, Out: true, Date: 20, EditDate: 40, Message: "new", Entities: []tg.MessageEntityClass{&tg.MessageEntityBold{Length: 3}}}
		if folderPeerKey(r.Peer, 0) == "channel:7" {
			msg.PeerID = &tg.PeerChannel{ChannelID: 7}
			updates = append(updates, &tg.UpdateEditChannelMessage{Message: msg})
		} else {
			msg.PeerID = &tg.PeerUser{UserID: 4}
			updates = append(updates, &tg.UpdateEditMessage{Message: msg})
		}
	}
	return &tg.Updates{Updates: updates}, nil
}

func replyFixture(t *testing.T) (*Manager, *actionReplyFake) {
	t.Helper()
	m, _ := actionFixture(t, false)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:7", ID: 7, Kind: store.KindChannel, AccessHash: 77}); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"user:4", "channel:7"} {
		for _, id := range []int{11, 12} {
			if err := m.st.UpsertMessage(store.Message{PeerKey: key, MsgID: id, TS: 20, Out: true, Text: "original"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	return m, &actionReplyFake{t: t, after: func() {}}
}

func TestForwardResponseIdentity(t *testing.T) {
	m, f := replyFixture(t)
	rows, err := m.forwardMessages(t.Context(), f, func() bool { return true }, "user:4", "channel:7", []int{11, 12}, ForwardOptions{})
	if err != nil || len(rows) != 2 || rows[0].MsgID != 43 || rows[1].MsgID != 44 || f.calls != 1 {
		t.Fatalf("forwarded: %+v %v", rows, err)
	}
	for _, id := range []int{45, 99} {
		if _, err := m.st.GetMessage("channel:7", id); err == nil {
			t.Fatal("unrelated update cached")
		}
	}
	if p, err := m.st.GetPeer("user:75"); err != nil || p.Title != "Forward source" {
		t.Fatalf("source: %+v %v", p, err)
	}
}

func TestForwardResponseScope(t *testing.T) {
	for _, test := range []string{"changed account", "removed", "refused", "partial", "timed", "duplicate", "synthetic"} {
		t.Run(test, func(t *testing.T) {
			m, f := replyFixture(t)
			active := true
			ids := []int{11, 12}
			wantCalls := 0
			switch test {
			case "changed account":
				f.after = func() { active = false }
				wantCalls = 1
			case "partial":
				f.unlinked = true
				wantCalls = 1
			case "refused":
				f.fail = true
				wantCalls = 1
			case "removed":
				if err := m.st.DeleteMessage("user:4", 12); err != nil {
					t.Fatal(err)
				}
			case "timed":
				if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: 12, TTL: 15}); err != nil {
					t.Fatal(err)
				}
			case "duplicate":
				ids[1] = 11
			case "synthetic":
				ids[1] = synthBase + 4
			}
			if _, err := m.forwardMessages(t.Context(), f, func() bool { return active }, "user:4", "channel:7", ids, ForwardOptions{}); err == nil || f.calls != wantCalls {
				t.Fatalf("err=%v calls=%d", err, f.calls)
			}
			if _, err := m.st.GetMessage("channel:7", 43); err == nil {
				t.Fatal("unconfirmed row cached")
			}
		})
	}
}

func TestEditResponseIdentity(t *testing.T) {
	for _, key := range []string{"user:4", "channel:7"} {
		m, f := replyFixture(t)
		saved, err := m.editMessage(t.Context(), f, func() bool { return true }, key, 11, "new", nil)
		if err != nil || saved.MsgID != 11 || saved.PeerKey != key || saved.Text != "new" || saved.EditTS != 40 || saved.Entities == "" {
			t.Fatalf("saved=%+v err=%v", saved, err)
		}
		if _, err := m.st.GetMessage(key, 81); err == nil {
			t.Fatal("cached an unrelated update as edit")
		}
	}
}

func TestEditResponseCannotInventOrRevive(t *testing.T) {
	for _, test := range []string{"other update", "deleted", "newer", "changed account"} {
		t.Run(test, func(t *testing.T) {
			m, f := replyFixture(t)
			active := true
			f.fail = test == "other update"
			f.after = func() {
				switch test {
				case "deleted":
					if err := m.st.DeleteMessage("user:4", 11); err != nil {
						t.Fatal(err)
					}
				case "newer":
					if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: 11, EditTS: 50, Text: "later"}); err != nil {
						t.Fatal(err)
					}
				case "changed account":
					active = false
				}
			}
			if _, err := m.editMessage(t.Context(), f, func() bool { return active }, "user:4", 11, "new", nil); !errors.Is(err, ErrMessageActionUnconfirmed) {
				t.Fatalf("unconfirmed edit: %v", err)
			}
			row, err := m.st.GetMessage("user:4", 11)
			if test == "deleted" {
				if err == nil {
					t.Fatalf("revived: %+v", row)
				}
				return
			}
			want := "original"
			if test == "newer" {
				want = "later"
			}
			if err != nil || row.Text != want {
				t.Fatalf("overwritten: %+v %v", row, err)
			}
		})
	}
}

func TestForwardNeedsActionMapping(t *testing.T) {
	msg := &tg.Message{ID: 22, Out: true, PeerID: &tg.PeerUser{UserID: 7}}
	msg.SetFwdFrom(tg.MessageFwdHeader{Date: 1})
	updates := []tg.UpdateClass{&tg.UpdateNewMessage{Message: msg}}
	check := func(want int) {
		t.Helper()
		if got := confirmedOutgoingMessages(updates, "user:7", []int64{44}, 0); len(got) != want {
			t.Fatalf("got %d mapped messages, want %d", len(got), want)
		}
	}
	check(0)
	updates = append(updates, &tg.UpdateMessageID{RandomID: 42, ID: 35})
	check(0)
	updates = append(updates, &tg.UpdateMessageID{RandomID: 44, ID: 22})
	check(1)
	updates = append(updates, &tg.UpdateMessageID{RandomID: 44, ID: 23})
	check(0)
}

func TestDeletedUserIsReadableButNotADestination(t *testing.T) {
	m, f := replyFixture(t)
	user := store.Peer{Key: "user:4", ID: 4, Kind: store.KindUser, Title: "Deleted Account", AccessHash: 99}
	if err := m.st.UpsertPeer(user); err != nil {
		t.Fatal(err)
	}
	if _, err := m.outgoingPeer(user.Key); err != nil {
		t.Fatalf("title alone blocked send: %v", err)
	}
	user.Deleted = true
	if _, err := m.st.MarkUserDeleted(user); err != nil {
		t.Fatal(err)
	}
	if _, err := m.messagePeer(user.Key); err != nil {
		t.Fatalf("history blocked: %v", err)
	}
	if _, err := m.outgoingPeer(user.Key); err == nil {
		t.Fatal("deleted recipient accepted")
	}
	current := func() bool { return true }
	if _, err := m.editMessage(t.Context(), f, current, user.Key, 11, "new", nil); err == nil || f.calls != 0 {
		t.Fatalf("edit: %v, calls %d", err, f.calls)
	}
	if _, err := m.forwardMessages(t.Context(), f, current, "channel:7", user.Key, []int{11, 12}, ForwardOptions{}); err == nil || f.calls != 0 {
		t.Fatalf("forward in: %v, calls %d", err, f.calls)
	}
	if _, err := m.forwardMessages(t.Context(), f, current, user.Key, "channel:7", []int{11, 12}, ForwardOptions{}); err != nil || f.calls != 1 {
		t.Fatalf("forward out: %v, calls %d", err, f.calls)
	}
}

func TestForwardOptions(t *testing.T) {
	for _, opt := range []ForwardOptions{{Silent: true}, {DropAuthor: true}, {Silent: true, DropAuthor: true, DropMediaCaptions: true}, {DropMediaCaptions: true}} {
		m, f := replyFixture(t)
		f.options = opt
		_, err := m.forwardMessages(t.Context(), f, func() bool { return true }, "user:4", "channel:7", []int{11, 12}, opt)
		if opt.Valid() && (err != nil || f.calls != 1) || !opt.Valid() && (err == nil || f.calls != 0) {
			t.Fatalf("options %+v calls %d err %v", opt, f.calls, err)
		}
	}
}

type savedForwardFake struct {
	*actionReplyFake
}

func (f *savedForwardFake) MessagesForwardMessages(_ context.Context, r *tg.MessagesForwardMessagesRequest) (tg.UpdatesClass, error) {
	f.calls++
	if _, ok := r.ToPeer.(*tg.InputPeerSelf); !ok || len(r.RandomID) != 1 {
		f.t.Fatalf("expected Saved Messages, got %+v", r)
	}
	return &tg.Updates{Updates: []tg.UpdateClass{
		&tg.UpdateMessageID{RandomID: r.RandomID[0], ID: 300},
		&tg.UpdateNewMessage{Message: &tg.Message{ID: 300, Date: 800, Out: true, PeerID: &tg.PeerUser{UserID: 90}, Message: "saved"}},
	}}, nil
}

func TestForwardToSavedWithoutDialog(t *testing.T) {
	m, f := replyFixture(t)
	m.self = &Self{ID: 90}
	rows, err := m.forwardMessages(t.Context(), &savedForwardFake{f}, func() bool { return true }, "user:4", "user:90", []int{11}, ForwardOptions{})
	if err != nil || len(rows) != 1 || rows[0].PeerKey != "user:90" || f.calls != 1 {
		t.Fatalf("saved: %+v err=%v calls=%d", rows, err, f.calls)
	}
}

type scheduledForwardFake struct {
	*actionReplyFake
	date int
}

func (f *scheduledForwardFake) MessagesForwardMessages(_ context.Context, r *tg.MessagesForwardMessagesRequest) (tg.UpdatesClass, error) {
	f.calls++
	if at, ok := r.GetScheduleDate(); !ok || at != f.date || !r.Silent {
		f.t.Fatalf("wrong schedule %v", r)
	}
	return &tg.Updates{Updates: []tg.UpdateClass{
		&tg.UpdateNewScheduledMessage{Message: &tg.Message{ID: 300, Date: f.date, PeerID: &tg.PeerChannel{ChannelID: 7}}},
		&tg.UpdateMessageID{ID: 300, RandomID: r.RandomID[0]},
	}}, nil
}
func TestScheduledForwardStaysOutOfHistory(t *testing.T) {
	m, f := replyFixture(t)
	now := int(time.Now().Unix())
	rpc := &scheduledForwardFake{f, now + 3600}
	for _, at := range []int{-1, now - 10, now + 3, now + 3600} {
		rows, err := m.forwardMessages(t.Context(), rpc, func() bool { return true }, "user:4", "channel:7", []int{11}, ForwardOptions{ScheduleDate: at, Silent: true})
		if (err == nil) != (at == rpc.date) || len(rows) != 0 {
			t.Fatalf("date %d: %v %v", at, err, rows)
		}
	}
	if f.calls != 1 {
		t.Fatalf("sent %d times", f.calls)
	}
	if _, err := m.st.GetMessage("channel:7", 300); err == nil {
		t.Fatal("scheduled ID written into ordinary chat")
	}
	updates := []tg.UpdateClass{&tg.UpdateMessageID{ID: 300, RandomID: 42}, &tg.UpdateNewScheduledMessage{Message: &tg.Message{ID: 300, Date: rpc.date, PeerID: &tg.PeerChannel{ChannelID: 7}}}}
	for _, date := range []int{0, rpc.date + 1} {
		if len(confirmedOutgoingMessages(updates, "channel:7", []int64{42}, date)) != 0 {
			t.Fatal("accepted an unrelated scheduled result")
		}
	}
}
