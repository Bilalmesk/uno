package tg

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strconv"

	"github.com/gotd/td/tg"
)

var ErrGroupDefaults = errors.New("could not confirm group permissions")

type GroupDefaults struct {
	Revision string          `json:"revision"`
	Allowed  map[string]bool `json:"allowed"`
}

// Only expose independently editable permissions. Telegram encodes a checked
// permission as a cleared restriction. Preserve the remaining bits verbatim.
func defaultFields(c *tg.Channel, r *tg.ChatBannedRights) map[string]*bool {
	fields := map[string]*bool{
		"text": &r.SendPlain, "photos": &r.SendPhotos, "videos": &r.SendVideos,
		"files": &r.SendDocs, "music": &r.SendAudios, "voice": &r.SendVoices,
		"round": &r.SendRoundvideos, "polls": &r.SendPolls, "links": &r.EmbedLinks,
		"reactions": &r.SendReactions, "invite": &r.InviteUsers, "tags": &r.EditRank,
		"stickers": &r.SendStickers, "gifs": &r.SendGifs, "games": &r.SendGames, "inline": &r.SendInline,
	}
	if c.Forum {
		fields["topics"] = &r.ManageTopics
	}
	if !c.HasLink && c.Username == "" && len(c.Usernames) == 0 {
		fields["pin"] = &r.PinMessages
		fields["info"] = &r.ChangeInfo
	}
	return fields
}

func groupDefaults(c *tg.Channel) *GroupDefaults {
	if c == nil || c.Min || c.Left || !c.Megagroup || c.Broadcast || c.Gigagroup {
		return nil
	}
	admin, ok := c.GetAdminRights()
	if !c.Creator && (!ok || !admin.BanUsers) {
		return nil
	}
	r, ok := c.GetDefaultBannedRights()
	// Avoid interpreting legacy blanket restrictions as granular permissions.
	if !ok || r.ViewMessages || r.SendMessages || r.SendMedia || r.UntilDate != 0 || (r.SendPlain && !r.EmbedLinks) {
		return nil
	}
	r.SetFlags()
	fields := defaultFields(c, &r)
	allowed := make(map[string]bool, len(fields))
	for k, v := range fields {
		allowed[k] = !*v
	}
	_, private := fields["pin"]
	rev := fmt.Sprintf("%d/%d/%t/%t", c.ID, r.Flags, c.Forum, private)
	return &GroupDefaults{Revision: fmt.Sprintf("%x", sha256.Sum256([]byte(rev))), Allowed: allowed}
}

// The request contains only the names of changed checkboxes. It cannot
// replace the whole group policy with a client-supplied rights mask.
func changeDefaults(c *tg.Channel, revision string, changes []string) (tg.ChatBannedRights, bool) {
	snapshot := groupDefaults(c)
	if snapshot == nil || snapshot.Revision != revision || len(changes) == 0 {
		return tg.ChatBannedRights{}, false
	}
	r := c.DefaultBannedRights
	fields := defaultFields(c, &r)
	// gotd's SetFlags ORs bits into the existing mask. Retain any bits unknown
	// to this schema, then rebuild known bits from the edited fields.
	known := r
	known.Flags = 0
	known.SetFlags()
	r.Flags &^= known.Flags
	for _, k := range changes {
		v := fields[k]
		if v == nil {
			return tg.ChatBannedRights{}, false
		}
		*v = !*v
		delete(fields, k)
	}
	if r.SendPlain && !r.EmbedLinks {
		return tg.ChatBannedRights{}, false
	}
	r.SetFlags()
	return r, true
}

type defaultsRPC interface {
	ChannelsGetFullChannel(context.Context, tg.InputChannelClass) (*tg.MessagesChatFull, error)
	MessagesEditChatDefaultBannedRights(context.Context, *tg.MessagesEditChatDefaultBannedRightsRequest) (tg.UpdatesClass, error)
}

func (m *Manager) EditGroupDefaults(ctx context.Context, account, key, revision string, changes []string) (*GroupDefaults, error) {
	s, err := m.joinRequestSession()
	if err != nil || account != strconv.FormatInt(s.selfID, 10) {
		return nil, ErrGroupDefaults
	}
	_, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) {
		return nil, ErrGroupDefaults
	}
	return applyDefaults(ctx, s.client.API(), s.current, peer.(*tg.InputPeerChannel), revision, changes)
}

func applyDefaults(ctx context.Context, api defaultsRPC, current func() bool, peer *tg.InputPeerChannel, revision string, changes []string) (*GroupDefaults, error) {
	read := func() *tg.Channel {
		if !current() || ctx.Err() != nil {
			return nil
		}
		full, err := api.ChannelsGetFullChannel(ctx, &tg.InputChannel{ChannelID: peer.ChannelID, AccessHash: peer.AccessHash})
		if err != nil || full == nil || !current() || ctx.Err() != nil {
			return nil
		}
		info, _ := full.FullChat.(*tg.ChannelFull)
		if info == nil || info.ID != peer.ChannelID {
			return nil
		}
		var found *tg.Channel
		for _, raw := range full.Chats {
			if c, ok := raw.(*tg.Channel); ok && c != nil && c.ID == peer.ChannelID {
				if found != nil {
					return nil
				}
				found = c
			}
		}
		return found
	}
	c := read()
	r, ok := changeDefaults(c, revision, changes)
	if !ok || !current() || ctx.Err() != nil {
		return nil, ErrGroupDefaults
	}
	_, err := api.MessagesEditChatDefaultBannedRights(ctx, &tg.MessagesEditChatDefaultBannedRightsRequest{Peer: peer, BannedRights: r})
	if err != nil {
		return nil, ErrGroupDefaults
	}
	after := groupDefaults(read())
	expected := *c
	expected.SetDefaultBannedRights(r)
	if after == nil || after.Revision != groupDefaults(&expected).Revision || !current() || ctx.Err() != nil {
		return nil, ErrGroupDefaults
	}
	return after, nil
}
