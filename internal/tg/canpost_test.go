package tg

import (
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Whether this account may post, from the rights Telegram sends on the channel
// object. The two cases that matter most are the last two: a min object and a
// channel object with no rights must answer unknown, because answering "no"
// there would take the composer away from a channel that can be posted in.
func TestCanPostFromTheChannelsRights(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	past := int(now.Add(-time.Hour).Unix())
	future := int(now.Add(time.Hour).Unix())

	withBan := func(c tg.Channel, send bool, until int) tg.Channel {
		c.SetBannedRights(tg.ChatBannedRights{SendMessages: send, UntilDate: until})
		return c
	}
	plainOnly := func(c tg.Channel, plain bool, until int) tg.Channel {
		c.SetBannedRights(tg.ChatBannedRights{SendPlain: plain, UntilDate: until})
		return c
	}
	withDefault := func(c tg.Channel, send bool, until int) tg.Channel {
		c.SetDefaultBannedRights(tg.ChatBannedRights{SendMessages: send, UntilDate: until})
		return c
	}
	// admin_rights is a conditional field on channel: the wire carries it, and
	// sets its flag, only when Telegram means to send rights. A struct with the
	// field filled and the flag clear is not a shape the server can produce, and
	// reading it as a grant is what made a channel the account had left look
	// postable. So build the admin cases the way the decoder does.
	adminWith := func(c tg.Channel, rights tg.ChatAdminRights) tg.Channel {
		c.SetAdminRights(rights)
		return c
	}

	for _, tc := range []struct {
		name    string
		channel tg.Channel
		want    *bool
	}{
		{
			name:    "the creator posts in a broadcast channel",
			channel: tg.Channel{ID: 1, Creator: true},
			want:    canPostAnswer(true),
		},
		{
			name:    "an admin with post_messages posts in a broadcast channel",
			channel: adminWith(tg.Channel{ID: 1}, tg.ChatAdminRights{PostMessages: true}),
			want:    canPostAnswer(true),
		},
		{
			name:    "an anonymous admin still needs post_messages, and has it",
			channel: adminWith(tg.Channel{ID: 1}, tg.ChatAdminRights{PostMessages: true, Anonymous: true}),
			want:    canPostAnswer(true),
		},
		{
			name:    "an admin without post_messages cannot post to a broadcast channel",
			channel: adminWith(tg.Channel{ID: 1}, tg.ChatAdminRights{DeleteMessages: true}),
			want:    canPostAnswer(false),
		},
		{
			name:    "rights sitting on the struct without the field flag are not a grant",
			channel: tg.Channel{ID: 1, AdminRights: tg.ChatAdminRights{PostMessages: true}},
			want:    canPostAnswer(false),
		},
		{
			name:    "a plain subscriber of a broadcast channel cannot post",
			channel: tg.Channel{ID: 1},
			want:    canPostAnswer(false),
		},
		{
			name:    "a megagroup with default_banned_rights.send_messages cannot post",
			channel: withDefault(tg.Channel{ID: 1, Megagroup: true}, true, 0),
			want:    canPostAnswer(false),
		},
		{
			name:    "a megagroup ban whose until_date has passed is not a ban",
			channel: withBan(tg.Channel{ID: 1, Megagroup: true}, true, past),
			want:    canPostAnswer(true),
		},
		{
			name:    "a megagroup ban with no end is still a ban",
			channel: withBan(tg.Channel{ID: 1, Megagroup: true}, true, 0),
			want:    canPostAnswer(false),
		},
		{
			name:    "a megagroup ban that has not expired is a ban",
			channel: withBan(tg.Channel{ID: 1, Megagroup: true}, true, future),
			want:    canPostAnswer(false),
		},
		{
			name:    "a channel left with join_to_send needs a join first",
			channel: tg.Channel{ID: 1, Left: true, JoinToSend: true},
			want:    canPostAnswer(false),
		},
		{
			name:    "a min channel carries no rights, so the answer is unknown",
			channel: tg.Channel{ID: 1, Min: true},
			want:    nil,
		},
		{
			name:    "an ordinary megagroup keeps the composer",
			channel: tg.Channel{ID: 1, Megagroup: true},
			want:    canPostAnswer(true),
		},
		{
			name:    "a megagroup that bans only plain text keeps the composer",
			channel: plainOnly(tg.Channel{ID: 1, Megagroup: true}, true, future),
			want:    canPostAnswer(true),
		},
		{
			name:    "a megagroup that bans sending outright hides it",
			channel: withBan(tg.Channel{ID: 1, Megagroup: true}, true, future),
			want:    canPostAnswer(false),
		},
		{
			name: "an expired personal denial does not cancel a default one",
			channel: func() tg.Channel {
				c := withBan(tg.Channel{ID: 1, Megagroup: true}, true, past)
				c.SetDefaultBannedRights(tg.ChatBannedRights{SendMessages: true, UntilDate: 0})
				return c
			}(),
			want: canPostAnswer(false),
		},
		{
			name:    "personal text-only restriction cannot mask active default outright denial",
			channel: withDefault(plainOnly(tg.Channel{ID: 1, Megagroup: true}, true, future), true, 0),
			want:    canPostAnswer(false),
		},
		{
			name:    "personal text-only restriction with expired default outright denial keeps composer",
			channel: withDefault(plainOnly(tg.Channel{ID: 1, Megagroup: true}, true, future), true, past),
			want:    canPostAnswer(true),
		},
		{
			name: "personal outright denial dominates default text-only restriction",
			channel: func() tg.Channel {
				c := withBan(tg.Channel{ID: 1, Megagroup: true}, true, future)
				c.SetDefaultBannedRights(tg.ChatBannedRights{SendPlain: true, UntilDate: 0})
				return c
			}(),
			want: canPostAnswer(false),
		},
		{
			name: "a default plain-text ban alone keeps the composer",
			channel: func() tg.Channel {
				c := tg.Channel{ID: 1, Megagroup: true}
				c.SetDefaultBannedRights(tg.ChatBannedRights{SendPlain: true, UntilDate: 0})
				return c
			}(),
			want: canPostAnswer(true),
		},
	} {
		got := canPostFrom(&tc.channel, now)
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

// A later object with no rights must not clear an answer already known: the
// dialog list sends channels without rights and arrives after the open.
func TestAnObjectWithNoRightsDoesNotClearTheAnswer(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	known := store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, Title: "News", BroadcastPost: canPostAnswer(false)}
	if err := st.UpsertPeer(known); err != nil {
		t.Fatal(err)
	}
	unknown := store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, Title: "News"}
	if err := st.UpsertPeer(unknown); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetPeer("channel:7")
	if err != nil {
		t.Fatal(err)
	}
	if got.BroadcastPost == nil || *got.BroadcastPost {
		t.Fatalf("the posting answer is %v after a row with no rights, want the known no", got.BroadcastPost)
	}
	// And a row that states a new answer replaces it.
	if err := st.UpsertPeer(store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, Title: "News", BroadcastPost: canPostAnswer(true)}); err != nil {
		t.Fatal(err)
	}
	if got, err = st.GetPeer("channel:7"); err != nil {
		t.Fatal(err)
	}
	if got.BroadcastPost == nil || !*got.BroadcastPost {
		t.Fatalf("the posting answer is %v after a row that states yes, want yes", got.BroadcastPost)
	}
}
