package tg

import (
	"context"
	"testing"
)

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
