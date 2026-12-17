package tg

import (
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

// A phone-call service message carries the only facts a call has: which way it
// went, whether it was picked up, why it ended and whether it was video. These
// pin the cache row to keep them, because a card that only says "a call
// happened" says nothing.
func TestServiceForCacheKeepsCallFacts(t *testing.T) {
	cases := []struct {
		name      string
		out       bool
		action    *tg.MessageActionPhoneCall
		direction string
		reason    string
		duration  int
		video     bool
		kind      string
	}{
		{
			name:      "an incoming call that was answered",
			action:    &tg.MessageActionPhoneCall{CallID: 7},
			direction: "in",
			kind:      "callstarted",
		},
		{
			name:      "an outgoing call that ended",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Duration: 125},
			direction: "out",
			duration:  125,
			kind:      "callended",
		},
		{
			name:      "a call nobody picked up",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonMissed{}},
			direction: "in",
			reason:    "missed",
			kind:      "callstarted",
		},
		{
			name:      "a call the other side was on",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonBusy{}},
			direction: "out",
			reason:    "busy",
			kind:      "callstarted",
		},
		{
			name:      "a call the line dropped",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonDisconnect{}},
			direction: "in",
			reason:    "disconnected",
			kind:      "callstarted",
		},
		{
			name:      "a video call",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Video: true, Duration: 40},
			direction: "in",
			duration:  40,
			video:     true,
			kind:      "callended",
		},
		{
			// Hung up with no talk time on the receiving side: the person
			// declined it. Without a word of its own this used to read as a
			// call that happened.
			name:      "a call the person declined",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
			reason:    "declined",
			kind:      "callended",
		},
		{
			name:      "a call the person placed and cancelled",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "out",
			reason:    "cancelled",
			kind:      "callended",
		},
		{
			// The same hangup after two minutes of talking is an ordinary
			// answered call, not a declined one.
			name:      "a call that ended by hangup after talking",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Duration: 120, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
			duration:  120,
			kind:      "callended",
		},
		{
			name:      "a call moved into a group call",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonMigrateConferenceCall{Slug: "chat"}},
			direction: "in",
			reason:    "migrated",
			kind:      "callended",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			row := serviceForCache("user:9", &tg.MessageService{
				ID:     88,
				Date:   1,
				Out:    tc.out,
				Action: tc.action,
			})
			if row.MediaKind != "service" {
				t.Fatalf("media kind = %q, want service", row.MediaKind)
			}
			var info MediaInfo
			if err := json.Unmarshal([]byte(row.MediaJSON), &info); err != nil {
				t.Fatalf("decode media json: %v", err)
			}
			if info.Name != tc.kind {
				t.Errorf("name = %q, want %q", info.Name, tc.kind)
			}
			if info.CallDirection != tc.direction {
				t.Errorf("call direction = %q, want %q", info.CallDirection, tc.direction)
			}
			if info.CallReason != tc.reason {
				t.Errorf("call reason = %q, want %q", info.CallReason, tc.reason)
			}
			if info.Duration != tc.duration {
				t.Errorf("duration = %d, want %d", info.Duration, tc.duration)
			}
			if info.Video != tc.video {
				t.Errorf("video = %v, want %v", info.Video, tc.video)
			}
		})
	}
}
