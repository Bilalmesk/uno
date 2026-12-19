package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type fakeAccountSessions struct {
	list        tg.AccountAuthorizations
	listErr     error
	missingList bool
	onList      func()
	resetErr    error
	reset       []int64
	resetBy     map[int64]bool
}

func (f *fakeAccountSessions) AccountGetAuthorizations(context.Context) (*tg.AccountAuthorizations, error) {
	if f.onList != nil {
		f.onList()
	}
	if f.listErr != nil {
		return nil, f.listErr
	}
	if f.missingList {
		return nil, nil
	}
	return &f.list, nil
}

func (f *fakeAccountSessions) AccountResetAuthorization(_ context.Context, hash int64) (bool, error) {
	f.reset = append(f.reset, hash)
	if f.resetErr != nil {
		return false, f.resetErr
	}
	if f.resetBy != nil && !f.resetBy[hash] {
		return false, nil
	}
	return true, nil
}

func sessionsFixture() *fakeAccountSessions {
	return &fakeAccountSessions{list: tg.AccountAuthorizations{
		AuthorizationTTLDays: 180,
		Authorizations: []tg.Authorization{
			{Hash: 111, Current: true, DeviceModel: "Uno Desktop", Platform: "Windows", AppName: "Uno", AppVersion: "0.1.68", OfficialApp: false, DateCreated: 1000, DateActive: 2000, IP: "10.0.0.1", Country: "MA"},
			{Hash: 222, DeviceModel: "Pixel 9", Platform: "Android", AppName: "Telegram", AppVersion: "11.2", OfficialApp: true, DateCreated: 900, DateActive: 1900, IP: "10.0.0.2", Country: "FR"},
		},
	}}
}

func TestAccountSessionsListKeepsEveryFactAndWhichIsCurrent(t *testing.T) {
	f := sessionsFixture()
	got, err := listAccountSessions(context.Background(), f, "42")
	if err != nil {
		t.Fatalf("list failed: %v", err)
	}
	if got.AccountID != "42" || got.TTLDays != 180 || len(got.Sessions) != 2 {
		t.Fatalf("unexpected list: %+v", got)
	}
	first, second := got.Sessions[0], got.Sessions[1]
	if !first.Current || first.Hash != "111" || first.DeviceModel != "Uno Desktop" || first.IP != "10.0.0.1" {
		t.Fatalf("the current session lost its facts: %+v", first)
	}
	if second.Current || second.Hash != "222" || second.AppName != "Telegram" || !second.OfficialApp || second.Country != "FR" {
		t.Fatalf("the other session lost its facts: %+v", second)
	}

}

func TestAccountSessionsNotSignedInRefusesBothReadAndEnd(t *testing.T) {
	m := &Manager{} // no session yet
	if _, err := m.GetAccountSessions(context.Background()); !errors.Is(err, ErrSessionsNotConnected) {
		t.Fatalf("read without a session: %v", err)
	}
	if _, err := m.EndAccountSession(context.Background(), "42", "222", "old-generation"); !errors.Is(err, ErrSessionsNotConnected) {
		t.Fatalf("end without a session: %v", err)
	}
}

func TestEndAccountSessionRefusesTheCurrentSessionUnknownHashAndGarbage(t *testing.T) {
	f := sessionsFixture()
	if _, err := endAccountSession(context.Background(), f, "111", alwaysCurrentSession); !errors.Is(err, ErrSessionsCurrent) {
		t.Fatalf("ending the current session must be refused: %v", err)
	}
	if len(f.reset) != 0 {
		t.Fatalf("the current session was reset: %v", f.reset)
	}
	if _, err := endAccountSession(context.Background(), f, "999", alwaysCurrentSession); !errors.Is(err, ErrSessionsUnknown) {
		t.Fatalf("an unknown hash must be refused: %v", err)
	}
	if _, err := endAccountSession(context.Background(), f, "not-a-number", alwaysCurrentSession); !errors.Is(err, ErrSessionsUnknown) {
		t.Fatalf("a garbage hash must be refused: %v", err)
	}
	if len(f.reset) != 0 {
		t.Fatalf("something was reset when it should have been refused: %v", f.reset)
	}
	ok, err := endAccountSession(context.Background(), f, "222", alwaysCurrentSession)
	if err != nil || !ok {
		t.Fatalf("ending another session failed: ok=%v err=%v", ok, err)
	}
	if len(f.reset) != 1 || f.reset[0] != 222 {
		t.Fatalf("wrong reset call: %v", f.reset)
	}
}

func TestEndAccountSessionReportsTelegramFailureAndFalse(t *testing.T) {
	f := sessionsFixture()
	f.resetErr = errors.New("Telegram said no")
	if _, err := endAccountSession(context.Background(), f, "222", alwaysCurrentSession); !errors.Is(err, f.resetErr) {
		t.Fatalf("reset error was swallowed: %v", err)
	}
	// Telegram answering false means the session was already gone.
	f.resetErr = nil
	f.resetBy = map[int64]bool{222: false}
	if ok, err := endAccountSession(context.Background(), f, "222", alwaysCurrentSession); err != nil || ok {
		t.Fatalf("a false answer must pass through: ok=%v err=%v", ok, err)
	}
}

func TestAccountSessionsListFailureIsReturned(t *testing.T) {
	f := sessionsFixture()
	f.listErr = errors.New("Telegram unavailable")
	if _, err := listAccountSessions(context.Background(), f, "42"); err == nil {
		t.Fatal("list error was swallowed")
	}
}

func TestAccountSessionsIncompleteListDoesNotAuthorizeChanges(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*fakeAccountSessions)
	}{
		{"missing", func(f *fakeAccountSessions) { f.missingList = true }},
		{"empty", func(f *fakeAccountSessions) { f.list.Authorizations = nil }},
		{"no current", func(f *fakeAccountSessions) { f.list.Authorizations[0].Current = false }},
		{"two current", func(f *fakeAccountSessions) { f.list.Authorizations[1].Current = true }},
		{"duplicate handle", func(f *fakeAccountSessions) {
			f.list.Authorizations = append(f.list.Authorizations, f.list.Authorizations[1])
		}},
		{"zero other handle", func(f *fakeAccountSessions) {
			f.list.Authorizations = append(f.list.Authorizations, tg.Authorization{})
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := sessionsFixture()
			tc.change(f)
			if _, err := listAccountSessions(t.Context(), f, "42"); !errors.Is(err, ErrSessionsUnavailable) {
				t.Error("incomplete list was offered as a verified list")
			}
			if _, err := endAccountSession(t.Context(), f, "222", alwaysCurrentSession); !errors.Is(err, ErrSessionsUnavailable) {
				t.Error("incomplete list was accepted for session termination")
			}
			if len(f.reset) != 0 {
				t.Error("reset called without a verified list")
			}
		})
	}
}

func TestAccountSessionsAcceptsZeroHandleForCurrentDevice(t *testing.T) {
	f := sessionsFixture()
	f.list.Authorizations[0].Hash = 0
	list, err := listAccountSessions(t.Context(), f, "42")
	if err != nil || len(list.Sessions) != 2 || !list.Sessions[0].Current {
		t.Fatalf("valid current device unavailable: %v", err)
	}
	ok, err := endAccountSession(t.Context(), f, "222", alwaysCurrentSession)
	if !ok || err != nil || len(f.reset) != 1 || f.reset[0] != 222 {
		t.Fatalf("verified other device not terminated: ok=%v err=%v calls=%v", ok, err, f.reset)
	}
}

func alwaysCurrentSession() bool { return true }

func TestEndAccountSessionReconnectWhileAuthorizationListIsPending(t *testing.T) {
	f := sessionsFixture()
	active := true
	f.onList = func() { active = false }
	_, err := endAccountSession(t.Context(), f, "222", func() bool { return active })
	if !errors.Is(err, ErrSessionsAccountChanged) || len(f.reset) != 0 {
		t.Fatalf("stale generation was allowed: err=%v reset=%v", err, f.reset)
	}
}
