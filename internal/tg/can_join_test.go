package tg

import (
	"testing"

	"uno/internal/store"
)

// canJoinChannel is the whole decision behind the Join bar. It has to say yes
// for a stranger, because that is the only way into a channel opened from a
// link, and no for an account Telegram says is already in. The chat list is not
// evidence either way: the two dialog-row cases below pin that, so a later
// change cannot quietly start hiding the bar from a member whose row went
// missing.
func TestCanJoinChannel(t *testing.T) {
	const peer = "channel:1234"
	cases := []struct {
		name    string
		joined  bool
		dialogs []store.Dialog
		want    bool
		why     string
	}{
		{
			name:   "in the channel, no dialog row",
			joined: true,
			want:   false,
			why:    "Telegram says the account is in the channel, so there is nothing to join",
		},
		{
			name:   "not in the channel, no dialog row",
			joined: false,
			want:   true,
			why:    "a stranger must be offered Join; hiding it here is the stuck state the bar exists to prevent",
		},
		{
			name:    "not in the channel, dialog row present",
			joined:  false,
			dialogs: []store.Dialog{{PeerKey: peer}},
			want:    true,
			why:     "a stale row must not hide the only way into a channel the account is not in",
		},
		{
			name:    "in the channel, dialog row present",
			joined:  true,
			dialogs: []store.Dialog{{PeerKey: peer}},
			want:    false,
			why:     "Telegram's answer decides, and a row agreeing with it changes nothing",
		},
		{
			name:    "dialog row for a different peer",
			joined:  false,
			dialogs: []store.Dialog{{PeerKey: "channel:9999"}, {PeerKey: "user:42"}},
			want:    true,
			why:     "another chat's row must not be read as this channel's membership",
		},
	}
	for _, c := range cases {
		if got := canJoinChannel(c.joined, c.dialogs, peer); got != c.want {
			t.Errorf("%s: canJoinChannel(joined=%v, %d dialog rows) = %v, want %v - %s",
				c.name, c.joined, len(c.dialogs), got, c.want, c.why)
		}
	}
}
