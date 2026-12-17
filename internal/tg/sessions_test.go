package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type fakeAccountSessions struct {
	list     tg.AccountAuthorizations
	listErr  error
	resetErr error
	reset    []int64
	resetBy  map[int64]bool
}

func (f *fakeAccountSessions) AccountGetAuthorizations(context.Context) (*tg.AccountAuthorizations, error) {
	if f.listErr != nil {
		return nil, f.listErr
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
	// A nil reply is an empty list, never a crash or a null JSON array.
	empty := accountSessionsFrom("42", nil)
	if empty.Sessions == nil || len(empty.Sessions) != 0 {
		t.Fatalf("nil reply should give an empty list: %+v", empty)
	}
}

func TestAccountSessionsNotSignedInRefusesBothReadAndEnd(t *testing.T) {
	m := &Manager{} // no session yet
	if _, err := m.GetAccountSessions(context.Background()); !errors.Is(err, ErrSessionsNotConnected) {
		t.Fatalf("read without a session: %v", err)
	}
	if _, err := m.EndAccountSession(context.Background(), "42", "222"); !errors.Is(err, ErrSessionsNotConnected) {
		t.Fatalf("end without a session: %v", err)
	}
}

func TestEndAccountSessionRefusesTheCurrentSessionUnknownHashAndGarbage(t *testing.T) {
	f := sessionsFixture()
	if _, err := endAccountSession(context.Background(), f, "111"); !errors.Is(err, ErrSessionsCurrent) {
		t.Fatalf("ending the current session must be refused: %v", err)
	}
	if len(f.reset) != 0 {
		t.Fatalf("the current session was reset: %v", f.reset)
	}
	if _, err := endAccountSession(context.Background(), f, "999"); !errors.Is(err, ErrSessionsUnknown) {
		t.Fatalf("an unknown hash must be refused: %v", err)
	}
	if _, err := endAccountSession(context.Background(), f, "not-a-number"); !errors.Is(err, ErrSessionsUnknown) {
		t.Fatalf("a garbage hash must be refused: %v", err)
	}
	if len(f.reset) != 0 {
		t.Fatalf("something was reset when it should have been refused: %v", f.reset)
	}
	ok, err := endAccountSession(context.Background(), f, "222")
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
	if _, err := endAccountSession(context.Background(), f, "222"); !errors.Is(err, f.resetErr) {
		t.Fatalf("reset error was swallowed: %v", err)
	}
	// Telegram answering false means the session was already gone.
	f.resetErr = nil
	f.resetBy = map[int64]bool{222: false}
	if ok, err := endAccountSession(context.Background(), f, "222"); err != nil || ok {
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
