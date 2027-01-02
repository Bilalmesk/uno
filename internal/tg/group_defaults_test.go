package tg

import (
	"context"
	"github.com/gotd/td/tg"
	"testing"
)

type defaultsFixture struct {
	channel *tg.Channel
	writes  int
	ignore  bool
}

func (f *defaultsFixture) ChannelsGetFullChannel(_ context.Context, _ tg.InputChannelClass) (*tg.MessagesChatFull, error) {
	c := *f.channel
	return &tg.MessagesChatFull{FullChat: &tg.ChannelFull{ID: c.ID}, Chats: []tg.ChatClass{&c}}, nil
}
func (f *defaultsFixture) MessagesEditChatDefaultBannedRights(_ context.Context, req *tg.MessagesEditChatDefaultBannedRightsRequest) (tg.UpdatesClass, error) {
	f.writes++
	if !f.ignore && req.Peer.(*tg.InputPeerChannel).ChannelID == f.channel.ID {
		f.channel.SetDefaultBannedRights(req.BannedRights)
	}
	return &tg.Updates{}, nil
}

func TestGroupDefaultsPreserveOtherRights(t *testing.T) {
	c := &tg.Channel{ID: 7, Megagroup: true, Creator: true}
	r := tg.ChatBannedRights{SendPhotos: true, ManageLinkedPeers: true, PinMessages: true}
	r.Flags.Set(31)
	r.SetFlags()
	c.SetDefaultBannedRights(r)
	prior := groupDefaults(c)
	if prior == nil || prior.Allowed["photos"] || !prior.Allowed["text"] {
		t.Fatal("inverted projection")
	}
	f := &defaultsFixture{channel: c}
	active := true
	save := func(rev string, changes ...string) (*GroupDefaults, error) {
		return applyDefaults(t.Context(), f, func() bool { return active }, &tg.InputPeerChannel{ChannelID: 7, AccessHash: 45}, rev, changes)
	}
	for _, bad := range [][]string{nil, {"text"}, {"topics"}, {"photos", "photos"}, {"view_messages"}, {"unknown"}} {
		if _, err := save(prior.Revision, bad...); err == nil {
			t.Fatal("accepted invalid change", bad)
		}
	}
	after, err := save(prior.Revision, "text", "links", "photos")
	if err != nil || after == nil || !after.Allowed["photos"] || after.Allowed["text"] || after.Allowed["links"] || f.writes != 1 {
		t.Fatal("wrong changes")
	}
	want := tg.ChatBannedRights{SendPlain: true, EmbedLinks: true, ManageLinkedPeers: true, PinMessages: true}
	want.Flags.Set(31)
	want.SetFlags()
	if c.DefaultBannedRights != want {
		t.Fatalf("unrelated flag changed or stale bit retained: %+v", c.DefaultBannedRights)
	}
	if _, err := save(prior.Revision, "photos"); err == nil {
		t.Fatal("stale review")
	}
	active = false
	if _, err := save(after.Revision, "photos"); err == nil {
		t.Fatal("retired session")
	}
	active = true
	c.Creator = false
	if _, err := save(after.Revision, "photos"); err == nil || f.writes != 1 {
		t.Fatal("revoked authority")
	}
	c.SetAdminRights(tg.ChatAdminRights{BanUsers: true})
	f.ignore = true
	if _, err := save(after.Revision, "photos"); err == nil || f.writes != 2 {
		t.Fatal("unconfirmed write or retry")
	}
}

func TestGroupDefaultsEligibility(t *testing.T) {
	c := tg.Channel{ID: 7, Megagroup: true, Creator: true, Forum: true}
	if groupDefaults(&c) != nil {
		t.Fatal("missing policy")
	}
	c.SetDefaultBannedRights(tg.ChatBannedRights{})
	if !groupDefaults(&c).Allowed["topics"] {
		t.Fatal("forum topics hidden")
	}
	for _, edit := range []func(*tg.Channel){
		func(c *tg.Channel) { c.HasLink = true }, func(c *tg.Channel) { c.Username = "public" },
	} {
		other := c
		edit(&other)
		for _, k := range []string{"pin", "info"} {
			if _, ok := changeDefaults(&other, groupDefaults(&other).Revision, []string{k}); ok {
				t.Fatal("public or linked group change")
			}
		}
	}
	for _, edit := range []func(*tg.Channel){
		func(c *tg.Channel) { c.Min = true }, func(c *tg.Channel) { c.Broadcast = true }, func(c *tg.Channel) { c.Left = true },
		func(c *tg.Channel) { c.DefaultBannedRights.SendMedia = true }, func(c *tg.Channel) { c.DefaultBannedRights.UntilDate = 1 },
		func(c *tg.Channel) { c.Creator = false; c.SetAdminRights(tg.ChatAdminRights{InviteUsers: true}) },
	} {
		other := c
		edit(&other)
		if groupDefaults(&other) != nil {
			t.Fatal("unsafe policy exposed")
		}
	}
}
