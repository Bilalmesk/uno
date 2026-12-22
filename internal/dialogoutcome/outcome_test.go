package dialogoutcome

import (
	"errors"
	"fmt"
	"testing"

	"github.com/gotd/td/tgerr"
)

func TestReasonForNamesTheDocumentedPinErrors(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"pin limit", tgerr.New(400, "PINNED_DIALOGS_TOO_MUCH"), ReasonPinLimit},
		{"empty chat", tgerr.New(400, "PEER_HISTORY_EMPTY"), ReasonEmptyChat},
		{"private channel", tgerr.New(400, "CHANNEL_PRIVATE"), ReasonChatPrivate},
		{"invalid peer", tgerr.New(400, "PEER_ID_INVALID"), ReasonPeerInvalid},
		{"invalid channel", tgerr.New(400, "CHANNEL_INVALID"), ReasonPeerInvalid},
		{"admin required", tgerr.New(400, "CHAT_ADMIN_REQUIRED"), ReasonAdminRequired},
		{"write forbidden", tgerr.New(400, "CHAT_WRITE_FORBIDDEN"), ReasonWriteForbidden},
		{"a name this build does not know", tgerr.New(400, "SOMETHING_NEW"), ""},
		{"a transport failure", errors.New("connection reset"), ""},
		{"no failure", nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := ReasonFor(tc.err); got != tc.want {
				t.Fatalf("ReasonFor(%v) = %q, want %q", tc.err, got, tc.want)
			}
		})
	}
}

// A refusal keeps the sentence the caller already produced, so every surface
// that does not read the outcome shows exactly what it showed before.
func TestRefusedKeepsTheSentenceAndTheReason(t *testing.T) {
	cause := fmt.Errorf("Telegram would not do that: %w", tgerr.New(400, "PINNED_DIALOGS_TOO_MUCH"))
	err := Refusal(cause, cause)
	if err.Error() != cause.Error() {
		t.Fatalf("message = %q, want %q", err.Error(), cause.Error())
	}
	got, ok := Of(err)
	if !ok {
		t.Fatal("Of did not recognise the outcome")
	}
	if got.Outcome != Refused || got.Reason != ReasonPinLimit {
		t.Fatalf("outcome = %q reason = %q, want %q / %q", got.Outcome, got.Reason, Refused, ReasonPinLimit)
	}
	// The cause stays reachable, so a caller that tests the RPC error still can.
	if !tgerr.Is(err, "PINNED_DIALOGS_TOO_MUCH") {
		t.Fatal("the wrapped RPC error is no longer reachable")
	}
}

// The caller hands in a sentence it has already produced and the error Telegram
// sent. The sentence no longer carries the name, so the reason has to come from
// the error: reading it off the sentence reported a named refusal with no reason
// at all, which is what the Linux job found.
func TestRefusalTakesItsReasonFromTheErrorNotTheSentence(t *testing.T) {
	cause := tgerr.New(400, "PINNED_DIALOGS_TOO_MUCH")
	sentence := errors.New("Telegram refused to pin this chat")
	got, ok := Of(Refusal(sentence, cause))
	if !ok || got.Outcome != Refused || got.Reason != ReasonPinLimit {
		t.Fatalf("outcome = %v (%v) reason = %q, want %q / %q", got, ok, got.Reason, Refused, ReasonPinLimit)
	}
	if got.Error() != sentence.Error() {
		t.Fatalf("message = %q, want the sentence %q", got.Error(), sentence.Error())
	}
	// A refusal with nothing behind it still refuses; it just has no reason.
	plain, ok := Of(Refusal(sentence, nil))
	if !ok || plain.Outcome != Refused || plain.Reason != "" {
		t.Fatalf("outcome = %v (%v) reason = %q, want %q with no reason", plain, ok, plain.Reason, Refused)
	}
}

// An accepted-but-unconfirmed action is never reported as a refusal: that is
// the difference between "nothing changed" and "check before trying again".
func TestUnverifiedIsNotARefusal(t *testing.T) {
	err := Uncertain(errors.New("Telegram accepted the action, but Uno could not refresh the chat."))
	got, ok := Of(err)
	if !ok || got.Outcome != Unverified {
		t.Fatalf("outcome = %v (%v), want %q", got, ok, Unverified)
	}
	if got.Reason != "" {
		t.Fatalf("an unverified outcome carries no refusal reason, got %q", got.Reason)
	}
	if refused, _ := Of(Refusal(errors.New("x"), errors.New("x"))); refused.Outcome == got.Outcome {
		t.Fatal("refused and unverified produced the same outcome")
	}
}

func TestStaleIsItsOwnOutcome(t *testing.T) {
	got, ok := Of(Unread(errors.New("that chat is no longer in the list")))
	if !ok || got.Outcome != Stale {
		t.Fatalf("outcome = %v (%v), want %q", got, ok, Stale)
	}
}

func TestNilCausesStayNil(t *testing.T) {
	for name, err := range map[string]error{
		"refused":    Refusal(nil, nil),
		"unverified": Uncertain(nil),
		"stale":      Unread(nil),
	} {
		if err != nil {
			t.Fatalf("%s(nil) = %v, want nil", name, err)
		}
	}
}
