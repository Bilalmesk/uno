package tg

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// Every refusal a person can hit during login has to come back as a sentence
// they can act on, not as Telegram's own error name.
func TestHumanErrorMapsTheLoginRefusals(t *testing.T) {
	cases := []struct {
		code int
		name string
		want string
	}{
		{400, "PASSWORD_HASH_INVALID", "that password is not correct"},
		{400, "PHONE_CODE_INVALID", "that login code is not correct"},
		{400, "PHONE_CODE_EXPIRED", "that login code has expired, ask for a new one"},
		{400, "PHONE_CODE_EMPTY", "enter the code Telegram sent you"},
		{400, "PHONE_NUMBER_INVALID", "that phone number does not look right, use the international format"},
		{400, "PHONE_NUMBER_BANNED", "Telegram has banned this phone number"},
		{401, "AUTH_RESTART", "the login expired, start again with your phone number"},
	}
	for _, c := range cases {
		got := humanError(tgerr.New(c.code, c.name))
		if got == nil {
			t.Fatalf("%s: got nil", c.name)
		}
		if got.Error() != c.want {
			t.Errorf("%s: %q, want %q", c.name, got.Error(), c.want)
		}
	}
}

// A flood wait is not just an error: it carries how long the account has to
// wait, and the interface counts that down. Losing it means a dead end.
func TestHumanErrorTurnsAFloodWaitIntoAWaitError(t *testing.T) {
	got := humanError(tgerr.New(420, "FLOOD_WAIT_30"))
	var wait *WaitError
	if !errors.As(got, &wait) {
		t.Fatalf("FLOOD_WAIT_30 became %q (%T), want a *WaitError carrying 30s", got, got)
	}
	if wait.D != 30*time.Second {
		t.Fatalf("wait = %s, want 30s", wait.D)
	}
	if !strings.Contains(wait.Error(), "wait") {
		t.Fatalf("wait sentence = %q", wait.Error())
	}

	got = humanError(tgerr.New(420, "FLOOD_PREMIUM_WAIT_120"))
	if !errors.As(got, &wait) {
		t.Fatalf("FLOOD_PREMIUM_WAIT_120 became %q (%T), want a *WaitError", got, got)
	}
	if wait.D != 120*time.Second {
		t.Fatalf("wait = %s, want 120s", wait.D)
	}
}

// The other refusals a real sign-in produces. None of them may reach the
// person as Telegram's error name.
func TestHumanErrorNeverShowsATelegramErrorName(t *testing.T) {
	names := []string{
		"PHONE_NUMBER_FLOOD",
		"PHONE_CODE_HASH_EMPTY",
		"PHONE_NUMBER_OCCUPIED",
		"PHONE_PASSWORD_PROTECTED",
		"USER_DEACTIVATED_BAN",
		"SESSION_EXPIRED",
		"SESSION_REVOKED",
		"FLOOD_PREMIUM_WAIT_5",
	}
	for _, name := range names {
		err := tgerr.New(400, name)
		got := humanError(err)
		if got == nil {
			t.Fatalf("%s: got nil", name)
		}
		if got.Error() == err.Error() || strings.Contains(got.Error(), name) || strings.Contains(got.Error(), "rpc error") {
			t.Errorf("%s reaches the person unchanged: %q", name, got.Error())
		}
	}
}

func TestHumanErrorLeavesUnknownErrorsAlone(t *testing.T) {
	if got := humanError(nil); got != nil {
		t.Fatalf("nil became %v", got)
	}
	plain := errors.New("dial tcp 149.154.167.51:443: i/o timeout")
	if got := humanError(plain); got.Error() != plain.Error() {
		t.Fatalf("an unknown error was rewritten to %q", got.Error())
	}
}

func TestWaitSentence(t *testing.T) {
	cases := map[time.Duration]string{
		45 * time.Second:  "45 seconds",
		60 * time.Second:  "1 minute",
		120 * time.Second: "2 minutes",
		90 * time.Second:  "1:30",
	}
	for d, want := range cases {
		if got := humanWait(d); got != want {
			t.Errorf("humanWait(%s) = %q, want %q", d, got, want)
		}
	}
}

// gotd returns its own sentinel for two-step, whose message is only
// "2FA required". Matching the RPC name alone is what once showed Bilal a raw
// error instead of a password screen.
func TestIsPasswordNeeded(t *testing.T) {
	cases := []struct {
		err  error
		want bool
		why  string
	}{
		{nil, false, "no error"},
		{auth.ErrPasswordAuthNeeded, true, "gotd's own sentinel"},
		{tgerr.New(401, "SESSION_PASSWORD_NEEDED"), true, "the RPC name"},
		{errors.New("2FA required"), true, "the sentinel's message with no type"},
		{tgerr.New(400, "PHONE_CODE_INVALID"), false, "a wrong code is not a password"},
		{errors.New("something else"), false, "an unrelated error"},
	}
	for _, c := range cases {
		if got := isPasswordNeeded(c.err); got != c.want {
			t.Errorf("isPasswordNeeded(%v) = %v, want %v - %s", c.err, got, c.want, c.why)
		}
	}
}

// The code screen says where the code went and whether a call is on offer.
func TestDescribeSentCode(t *testing.T) {
	cases := []struct {
		name    string
		in      *tg.AuthSentCode
		channel string
		length  int
		canCall bool
	}{
		{"in the app", &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeApp{Length: 5}}, "app", 5, false},
		{"by SMS", &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeSMS{Length: 5}}, "sms", 5, false},
		{"by call", &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeCall{Length: 4}}, "call", 4, false},
		{"flash call", &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeFlashCall{}}, "flash", 0, false},
		{"missed call", &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeMissedCall{}}, "missed", 0, false},
	}
	for _, c := range cases {
		channel, length, canCall := describeSentCode(c.in)
		if channel != c.channel || length != c.length || canCall != c.canCall {
			t.Errorf("%s: got (%q, %d, %v), want (%q, %d, %v)", c.name, channel, length, canCall, c.channel, c.length, c.canCall)
		}
	}

	next := &tg.AuthSentCode{Type: &tg.AuthSentCodeTypeSMS{Length: 5}}
	next.SetNextType(&tg.AuthCodeTypeCall{})
	if _, _, canCall := describeSentCode(next); !canCall {
		t.Errorf("a call offered as the next way to deliver the code was not reported")
	}
}
