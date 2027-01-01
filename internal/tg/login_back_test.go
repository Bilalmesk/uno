package tg

import (
	"context"
	"testing"
	"time"

	"github.com/gotd/td/tg"
)

func TestResendDeadlineFollowsChallenge(t *testing.T) {
	m := &Manager{state: StateNeedCode}
	now := time.Now()
	sent := &tg.AuthSentCode{PhoneCodeHash: "first", Type: &tg.AuthSentCodeTypeApp{Length: 5}}
	sent.SetTimeout(60)
	sent.SetNextType(&tg.AuthCodeTypeCall{})
	m.rememberCode("+0000000", sent, now)
	for _, request := range []func(context.Context) error{m.ResendCode, m.RequestCallCode} {
		if got := m.Status(); got.ResendAt != now.Add(time.Minute).UnixMilli() || !got.CanCall {
			t.Fatal("changed deadline or missing call option")
		}
		if err := request(t.Context()); err == nil || err.Error() != "wait before requesting another login code" {
			t.Fatal("early delivery request reached client", err)
		}
	}
	m.rememberCode("+0000000", &tg.AuthSentCode{PhoneCodeHash: "next", Type: &tg.AuthSentCodeTypeSMS{Length: 6}}, now)
	if got := m.Status(); got.ResendAt != 0 || got.CanCall || got.CodeChannel != "sms" || got.CodeLength != 6 || m.codeHash != "next" {
		t.Fatal("new challenge inherited old delivery details")
	}
}

func TestLeavePasswordStepForgetsPendingLogin(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	m := &Manager{hub: NewHub(), state: StateNeedPassword, runContext: ctx, phone: "+0000000", codeHash: "fixture", passwordHint: "private", codeLength: 5, codeChannel: "sms", canCall: true}
	events, stop := m.hub.Subscribe()
	defer stop()
	m.credentialsMu.Lock()
	if _, ok := m.LeavePasswordStep(); ok {
		t.Fatal("interrupted in-flight check")
	}
	m.credentialsMu.Unlock()
	if m.state != StateNeedPassword || m.codeHash == "" {
		t.Fatal("busy refusal changed login")
	}
	status, ok := m.LeavePasswordStep()
	if !ok || status.State != StateNeedPhone || status.PasswordHint != "" || status.Phone != "" || status.CanCall || status.CodeChannel != "" || status.CodeLength != 0 || m.codeHash != "" {
		t.Fatal("pending login survived cancellation")
	}
	select {
	case event := <-events:
		if event.Type != "state" || event.Data.(Status).State != StateNeedPhone {
			t.Fatal("missing phone state")
		}
	default:
		t.Fatal("state not published")
	}
	if _, ok := m.LeavePasswordStep(); ok {
		t.Fatal("replayed back action")
	}
	m.state = StateNeedPassword
	m.self = &Self{ID: 1}
	if _, ok := m.LeavePasswordStep(); ok {
		t.Fatal("existing account cleared")
	}
	m.self = nil
	cancel()
	if _, ok := m.LeavePasswordStep(); ok {
		t.Fatal("retired run")
	}
}
