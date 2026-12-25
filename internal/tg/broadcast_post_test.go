package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

func TestBroadcastPostFromFullChannel(t *testing.T) {
	for _, tc := range []struct {
		name    string
		channel tg.Channel
		rights  *tg.ChatAdminRights
		want    string
	}{
		{name: "owner", channel: tg.Channel{Broadcast: true, Creator: true}, want: "allow"},
		{name: "posting-admin", channel: tg.Channel{Broadcast: true}, rights: &tg.ChatAdminRights{PostMessages: true}, want: "allow"},
		{name: "edit-only-admin", channel: tg.Channel{Broadcast: true}, rights: &tg.ChatAdminRights{EditMessages: true}, want: "deny"},
		{name: "member-or-revoked", channel: tg.Channel{Broadcast: true}, want: "deny"},
		{name: "flag-absent", channel: tg.Channel{Broadcast: true, AdminRights: tg.ChatAdminRights{PostMessages: true}}, want: "deny"},
		{name: "left-admin", channel: tg.Channel{Broadcast: true, Left: true}, rights: &tg.ChatAdminRights{PostMessages: true}, want: "deny"},
		{name: "min", channel: tg.Channel{Broadcast: true, Min: true}, want: "unknown"},
		{name: "min-claim", channel: tg.Channel{Broadcast: true, Min: true, Creator: true}, rights: &tg.ChatAdminRights{PostMessages: true}, want: "unknown"},
		// A megagroup the account administers may be posted in. The old rule
		// asked whether the channel was a broadcast one, which is false for
		// every megagroup, so it denied them all - which is why a group row's
		// stored false was never a verified denial.
		{name: "group", channel: tg.Channel{Megagroup: true}, rights: &tg.ChatAdminRights{PostMessages: true}, want: "allow"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.channel.ID = 9
			if tc.rights != nil {
				tc.channel.SetAdminRights(*tc.rights)
			}
			p := peerFromChannel(&tc.channel)
			got := "unknown"
			if p.BroadcastPost != nil {
				got = "deny"
				if *p.BroadcastPost {
					got = "allow"
				}
			}
			if got != tc.want || p.Group != tc.channel.Megagroup || p.Creator != tc.channel.Creator {
				t.Fatalf("broadcast snapshot = %s group=%t creator=%t, want %s", got, p.Group, p.Creator, tc.want)
			}
			t.Logf("BROADCAST_SNAPSHOT %s %s", tc.name, got)
		})
	}
	p := peerFromForbidden(&tg.ChannelForbidden{ID: 9, Broadcast: true})
	if p.BroadcastPost == nil || *p.BroadcastPost {
		t.Fatal("forbidden did not revoke posting")
	}
}
