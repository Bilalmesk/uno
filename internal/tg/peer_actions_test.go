package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type peerActionFake struct {
	blocked      bool
	blockCalls   int
	unblockCalls int
	reportCalls  int
	reportReq    *tg.AccountReportPeerRequest
	addCalls     int
	addReq       *tg.ContactsAddContactRequest
	failCall     error
	confirmBlock bool
	confirmAdd   bool
	user         tg.User
	blockedNow   bool
	profileID    int64
	// contactStaysFalse models a server answer that did not turn the contact
	// flag on, so the read-back cannot confirm the add.
	contactStaysFalse bool
}

var errPeerActionSynthetic = errors.New("synthetic refusal")

func (f *peerActionFake) ContactsBlock(_ context.Context, req *tg.ContactsBlockRequest) (bool, error) {
	f.blockCalls++
	if f.failCall != nil {
		return false, f.failCall
	}
	if u, ok := req.ID.(*tg.InputPeerUser); !ok || u.UserID != f.profileID {
		return false, errors.New("wrong block target")
	}
	f.blockedNow = true
	return true, nil
}

func (f *peerActionFake) ContactsUnblock(_ context.Context, req *tg.ContactsUnblockRequest) (bool, error) {
	f.unblockCalls++
	if f.failCall != nil {
		return false, f.failCall
	}
	if _, ok := req.ID.(*tg.InputPeerUser); !ok {
		return false, errors.New("wrong unblock target")
	}
	f.blockedNow = false
	return true, nil
}

func (f *peerActionFake) AccountReportPeer(_ context.Context, req *tg.AccountReportPeerRequest) (bool, error) {
	f.reportCalls++
	f.reportReq = req
	if f.failCall != nil {
		return false, f.failCall
	}
	return true, nil
}

func (f *peerActionFake) ContactsAddContact(_ context.Context, req *tg.ContactsAddContactRequest) (tg.UpdatesClass, error) {
	f.addCalls++
	f.addReq = req
	if f.failCall != nil {
		return nil, f.failCall
	}
	if _, ok := req.ID.(*tg.InputUser); !ok {
		return nil, errors.New("wrong contact target")
	}
	if !f.contactStaysFalse {
		f.user.Contact = true
	}
	return &tg.Updates{}, nil
}

func (f *peerActionFake) UsersGetFullUser(_ context.Context, req tg.InputUserClass) (*tg.UsersUserFull, error) {
	if f.failCall != nil {
		return nil, f.failCall
	}
	if in, ok := req.(*tg.InputUser); !ok || in.UserID != f.profileID {
		return nil, errors.New("profile read for the wrong user")
	}
	full := &tg.UsersUserFull{FullUser: tg.UserFull{ID: f.profileID}, Users: []tg.UserClass{&f.user}}
	full.FullUser.Blocked = f.blockedNow
	return full, nil
}

// stuckBlockFake confirms the block RPC but its profile read still says the
// user is not blocked, which is what a server that did not apply the change
// would answer.
type stuckBlockFake struct{ *peerActionFake }

func (s *stuckBlockFake) ContactsBlock(context.Context, *tg.ContactsBlockRequest) (bool, error) {
	s.blockCalls++
	return true, nil
}

func (f *peerActionFake) MessagesGetFullChat(context.Context, int64) (*tg.MessagesChatFull, error) {
	return nil, errors.New("not used")
}

func (f *peerActionFake) ChannelsGetFullChannel(context.Context, tg.InputChannelClass) (*tg.MessagesChatFull, error) {
	return nil, errors.New("not used")
}

// seedPeerActionUser stores a cached user with the action fake's identity and
// returns the fake wired as ready so linkReadSession's predicate is true.
func seedPeerActionUser(t *testing.T) (*Manager, *peerActionFake) {
	t.Helper()
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	if err := m.st.UpsertPeer(store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 555, Title: "Sample User"}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertPeer(store.Peer{Key: "chat:5", Kind: store.KindChat, ID: 5, Title: "Group"}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 99, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	f := &peerActionFake{profileID: 17, user: tg.User{ID: 17, FirstName: "Sample", LastName: "User"}}
	return m, f
}

func TestSetUserBlockedCallsTelegramAndConfirmsFromProfile(t *testing.T) {
	m, f := seedPeerActionUser(t)
	f.blockedNow = true
	profile, err := m.setUserBlocked(t.Context(), f, func() bool { return true }, "user:17", true)
	if err != nil || f.blockCalls != 1 || !profile.Blocked || profile.Peer != "user:17" {
		t.Fatalf("block: profile=%+v calls=%d err=%v", profile, f.blockCalls, err)
	}

	f.blockedNow = false
	profile, err = m.setUserBlocked(t.Context(), f, func() bool { return true }, "user:17", false)
	if err != nil || f.unblockCalls != 1 || profile.Blocked {
		t.Fatalf("unblock: profile=%+v calls=%d err=%v", profile, f.unblockCalls, err)
	}

	// Telegram claims the block but the profile it returns does not show it:
	// the action is not reported as confirmed.
	f.blockedNow = false
	// A fake that confirms the block RPC but still reports the user blocked is
	// the normal path; here a read-back that says unblocked after a block call
	// is modelled by forcing blockedNow off inside the read.
	stuck := &stuckBlockFake{peerActionFake: &peerActionFake{profileID: 17, user: tg.User{ID: 17, FirstName: "Sample"}}}
	if _, err := m.setUserBlocked(t.Context(), stuck, func() bool { return true }, "user:17", true); !errors.Is(err, ErrPeerActionUnconfirmed) {
		t.Fatalf("unconfirmed block err = %v", err)
	}

	// A group, a missing peer or a self chat is refused before any call.
	before := f.blockCalls + f.unblockCalls
	for _, key := range []string{"chat:5", "channel:9", "user:999", "user:2"} {
		if _, err := m.setUserBlocked(t.Context(), f, func() bool { return true }, key, true); !errors.Is(err, ErrPeerActionInvalid) {
			t.Fatalf("%s block err = %v", key, err)
		}
	}
	if f.blockCalls+f.unblockCalls != before {
		t.Fatalf("invalid peer reached Telegram")
	}

	// A Telegram refusal is passed back, never softened into success.
	f.failCall = errPeerActionSynthetic
	if _, err := m.setUserBlocked(t.Context(), f, func() bool { return true }, "user:17", true); err == nil {
		t.Fatal("block reported success after a server refusal")
	}
	f.failCall = nil
	// An offline session refuses up front.
	if _, err := m.setUserBlocked(t.Context(), f, func() bool { return false }, "user:17", true); !errors.Is(err, ErrPeerActionOffline) {
		t.Fatalf("offline block err = %v", err)
	}
}

func TestReportPeerUsesReasonCommentAndRefusesUnknown(t *testing.T) {
	m, f := seedPeerActionUser(t)
	if err := m.reportPeer(t.Context(), f, func() bool { return true }, "channel:9", " Spam ", " repeated ads "); err != nil {
		t.Fatal(err)
	}
	if f.reportCalls != 1 || f.reportReq == nil {
		t.Fatalf("report calls = %d", f.reportCalls)
	}
	if _, ok := f.reportReq.Peer.(*tg.InputPeerChannel); !ok {
		t.Fatalf("report peer = %T", f.reportReq.Peer)
	}
	if _, ok := f.reportReq.Reason.(*tg.InputReportReasonSpam); !ok {
		t.Fatalf("report reason = %T", f.reportReq.Reason)
	}
	if f.reportReq.Message != "repeated ads" {
		t.Fatalf("report comment = %q", f.reportReq.Message)
	}
	// An unknown reason never reaches Telegram.
	if err := m.reportPeer(t.Context(), f, func() bool { return true }, "channel:9", "nonsense", ""); !errors.Is(err, ErrPeerActionInvalid) || f.reportCalls != 1 {
		t.Fatalf("unknown reason: calls=%d err=%v", f.reportCalls, err)
	}
	// An unknown peer never reaches Telegram either.
	if err := m.reportPeer(t.Context(), f, func() bool { return true }, "user:999", "spam", ""); !errors.Is(err, ErrPeerActionInvalid) || f.reportCalls != 1 {
		t.Fatalf("unknown peer: calls=%d err=%v", f.reportCalls, err)
	}
	// A failed report is reported as a failure.
	f.failCall = errPeerActionSynthetic
	if err := m.reportPeer(t.Context(), f, func() bool { return true }, "channel:9", "spam", ""); err == nil {
		t.Fatal("report reported success after a server refusal")
	}
}

func TestAddContactNeedsANameAndConfirmsContactFlag(t *testing.T) {
	m, f := seedPeerActionUser(t)
	profile, err := m.addContact(t.Context(), f, func() bool { return true }, "user:17", " Sara ", " Amrani ")
	if err != nil || f.addCalls != 1 || !profile.Contact || profile.Peer != "user:17" {
		t.Fatalf("add contact: profile=%+v calls=%d err=%v", profile, f.addCalls, err)
	}
	if f.addReq.FirstName != "Sara" || f.addReq.LastName != "Amrani" || f.addReq.Phone != "" {
		t.Fatalf("add contact request: %+v", f.addReq)
	}
	if in, ok := f.addReq.ID.(*tg.InputUser); !ok || in.UserID != 17 || in.AccessHash != 555 {
		t.Fatalf("add contact target: %+v", f.addReq.ID)
	}

	// No name at all is refused before the call.
	if _, err := m.addContact(t.Context(), f, func() bool { return true }, "user:17", "  ", ""); err == nil || f.addCalls != 1 {
		t.Fatalf("empty name: calls=%d err=%v", f.addCalls, err)
	}
	// A group is not a contact target.
	if _, err := m.addContact(t.Context(), f, func() bool { return true }, "chat:5", "Sara", ""); !errors.Is(err, ErrPeerActionInvalid) || f.addCalls != 1 {
		t.Fatalf("group contact: calls=%d err=%v", f.addCalls, err)
	}
	// Telegram accepted the call but the profile still says non-contact: not
	// confirmed. The fixture user starts with Contact=false; a fake whose add
	// leaves it false models a server that took the call without the change.
	f.addReq, f.addCalls = nil, 0
	noConfirm := &peerActionFake{profileID: 17, user: tg.User{ID: 17, FirstName: "Sample"}}
	noConfirm.contactStaysFalse = true
	if _, err := m.addContact(t.Context(), noConfirm, func() bool { return true }, "user:17", "Sara", ""); !errors.Is(err, ErrPeerActionUnconfirmed) {
		t.Fatalf("unconfirmed add err = %v", err)
	}
}
