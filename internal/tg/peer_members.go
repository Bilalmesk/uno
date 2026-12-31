package tg

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var ErrPeerMembersUnavailable = errors.New("The member list is unavailable.")

// PeerMember is one person in a group, as the list draws them. Nothing here is
// cached: a member list is live or it is nothing, and a stale roster is worse
// than a refusal because it names people who have left.
type PeerMember struct {
	Key        string   `json:"key"`
	Kind       string   `json:"kind"`
	Name       string   `json:"name"`
	Username   string   `json:"username,omitempty"`
	Self       bool     `json:"self,omitempty"`
	Admin      bool     `json:"admin,omitempty"`
	Owner      bool     `json:"owner,omitempty"`
	Rank       string   `json:"rank,omitempty"`
	Rights     []string `json:"rights,omitempty"`
	PromotedBy string   `json:"promoted_by,omitempty"`
	promoterID int64
}

// PeerMembers is the roster for one chat. Total is what Telegram says the chat
// holds; Members is the page Uno asked for, so a thousand-member supergroup does
// not arrive as a thousand rows.
type PeerMembers struct {
	Peer    string       `json:"peer"`
	Total   int          `json:"total"`
	Members []PeerMember `json:"members"`
	Live    bool         `json:"live"`
}

// peerMembersLimit is one page. Telegram's own clients page as the reader
// scrolls; Uno draws a list that fits a window, and the total says how much is
// beyond it rather than pretending the page is everything.
const peerMembersLimit = 200

type peerMembersRPC interface {
	MessagesGetFullChat(context.Context, int64) (*tg.MessagesChatFull, error)
	ChannelsGetParticipants(context.Context, *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error)
}

// ChatPeerMembers lists the people in a group or a channel. Users have no
// roster, so a user peer is refused rather than answered with one row: a list
// of one is not the same thing as a chat with a member list.
func (m *Manager) ChatPeerMembers(ctx context.Context, key string) (PeerMembers, error) {
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady
	m.mu.Unlock()
	if !ready || self == nil || self.ID <= 0 {
		return PeerMembers{}, ErrPeerMembersUnavailable
	}
	peer, err := m.st.GetPeer(key)
	if err != nil || peer.ID <= 0 || key != fmt.Sprintf("%s:%d", peer.Kind, peer.ID) {
		return PeerMembers{}, ErrPeerMembersUnavailable
	}
	if (peer.Kind != store.KindChat && peer.Kind != store.KindChannel) || client == nil || peer.Deleted {
		return PeerMembers{}, ErrPeerMembersUnavailable
	}
	out, ok := fetchPeerMembers(ctx, client.API(), peer, self.ID)
	if !ok || ctx.Err() != nil {
		return PeerMembers{}, ErrPeerMembersUnavailable
	}
	// An account switch while the request was out makes this roster belong to
	// someone else's session, and it is thrown away rather than shown.
	m.mu.Lock()
	current := m.client == client && m.self == self && m.state == StateReady
	m.mu.Unlock()
	if !current {
		return PeerMembers{}, ErrPeerMembersUnavailable
	}
	return out, nil
}

func fetchPeerMembers(ctx context.Context, api peerMembersRPC, peer store.Peer, selfID int64) (PeerMembers, bool) {
	out := PeerMembers{Peer: peer.Key, Live: true, Members: []PeerMember{}}
	var ids []int64
	var users []tg.UserClass
	var flags map[int64]PeerMember
	if peer.Kind == store.KindChat {
		full, err := api.MessagesGetFullChat(ctx, peer.ID)
		if err != nil || full == nil {
			return PeerMembers{}, false
		}
		info, ok := full.FullChat.(*tg.ChatFull)
		if !ok || info == nil || info.ID != peer.ID {
			return PeerMembers{}, false
		}
		// A basic group carries its roster inside the full-chat object, as
		// ChatParticipants; the envelope around it only lists users.
		roster, _ := info.Participants.(*tg.ChatParticipants)
		if roster == nil || roster.ChatID != peer.ID {
			return PeerMembers{}, false
		}
		ids, flags = chatParticipantIDs(roster.Participants)
		out.Total = len(ids)
		users = full.Users
	} else {
		result, err := api.ChannelsGetParticipants(ctx, &tg.ChannelsGetParticipantsRequest{
			Channel: &tg.InputChannel{ChannelID: peer.ID, AccessHash: peer.AccessHash},
			Filter:  &tg.ChannelParticipantsRecent{},
			Offset:  0,
			Limit:   peerMembersLimit,
		})
		// There is no cached roster to reuse on a not-modified response.
		list, ok := result.(*tg.ChannelsChannelParticipants)
		if err != nil || !ok || list == nil {
			return PeerMembers{}, false
		}
		ids, flags = channelParticipantIDs(list.Participants)
		out.Total = list.Count
		users = list.Users
	}
	byID := make(map[int64]*tg.User, len(users))
	for _, raw := range users {
		if u, ok := raw.(*tg.User); ok && u != nil {
			byID[u.ID] = u
		}
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		// A roster names people, and Telegram can omit a user it will not
		// describe. A row with no name is dropped rather than drawn as a blank.
		u := byID[id]
		if id <= 0 || seen[id] || u == nil || u.Min {
			continue
		}
		seen[id] = true
		member := PeerMember{
			Key:      fmt.Sprintf("user:%d", id),
			Kind:     "user",
			Name:     profileText(u.FirstName+" "+u.LastName, 120, false),
			Username: profileUsername(u.Username),
			Self:     id == selfID,
		}
		if u.Bot {
			member.Kind = "bot"
		}
		if u.Deleted {
			member.Kind = "deleted"
		}
		if mark, ok := flags[id]; ok {
			member.Admin = mark.Admin
			member.Owner = mark.Owner
			member.Rank, member.Rights = mark.Rank, mark.Rights
			if p := byID[mark.promoterID]; mark.promoterID > 0 && p != nil && !p.Min && !p.Deleted {
				member.PromotedBy = profileText(p.FirstName+" "+p.LastName, 120, false)
			}
		}
		if member.Name == "" && member.Username == "" {
			member.Name = "Deleted account"
			member.Kind = "deleted"
		}
		out.Members = append(out.Members, member)
	}
	// The owner first, then admins, then everyone else, and the account itself
	// is marked rather than moved: a list that reorders under a reader is a list
	// they have to read twice.
	sort.SliceStable(out.Members, func(i, j int) bool {
		a, b := out.Members[i], out.Members[j]
		if a.Owner != b.Owner {
			return a.Owner
		}
		if a.Admin != b.Admin {
			return a.Admin
		}
		return false
	})
	return out, true
}

// chatParticipantIDs reads a basic group's roster. The creator and the admins
// are in it alongside the members, and each carries its own type.
func chatParticipantIDs(rows []tg.ChatParticipantClass) ([]int64, map[int64]PeerMember) {
	ids := make([]int64, 0, len(rows))
	flags := make(map[int64]PeerMember, len(rows))
	for _, raw := range rows {
		switch v := raw.(type) {
		case *tg.ChatParticipant:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
			}
		case *tg.ChatParticipantAdmin:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
				flags[v.UserID] = PeerMember{Admin: true}
			}
		case *tg.ChatParticipantCreator:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
				flags[v.UserID] = PeerMember{Admin: true, Owner: true}
			}
		}
	}
	return ids, flags
}

// Report only the flags supplied by Telegram. A roster is display data and
// cannot authorize an admin action. Basic groups have no per-admin flags.
func memberRights(r tg.ChatAdminRights) []string {
	var rights []string
	for _, flag := range []struct {
		key     string
		granted bool
	}{
		{"change_info", r.ChangeInfo}, {"post_messages", r.PostMessages},
		{"edit_messages", r.EditMessages}, {"delete_messages", r.DeleteMessages},
		{"ban_users", r.BanUsers}, {"invite_users", r.InviteUsers},
		{"pin_messages", r.PinMessages}, {"add_admins", r.AddAdmins},
		{"anonymous", r.Anonymous}, {"manage_call", r.ManageCall},
		{"manage_topics", r.ManageTopics}, {"post_stories", r.PostStories},
		{"edit_stories", r.EditStories}, {"delete_stories", r.DeleteStories},
		{"manage_direct_messages", r.ManageDirectMessages}, {"manage_ranks", r.ManageRanks},
		{"manage_linked_peers", r.ManageLinkedPeers}, {"manage_welcome_messages", r.ManageWelcomeMessages},
		{"other", r.Other},
	} {
		if flag.granted {
			rights = append(rights, flag.key)
		}
	}
	return rights
}

// channelParticipantIDs reads a channel's roster, where the admin and creator
// rows are separate types from a plain member.
func channelParticipantIDs(rows []tg.ChannelParticipantClass) ([]int64, map[int64]PeerMember) {
	ids := make([]int64, 0, len(rows))
	flags := make(map[int64]PeerMember, len(rows))
	for _, raw := range rows {
		switch v := raw.(type) {
		case *tg.ChannelParticipant:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
			}
		case *tg.ChannelParticipantSelf:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
			}
		case *tg.ChannelParticipantAdmin:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
				flags[v.UserID] = PeerMember{Admin: true, Rank: profileText(v.Rank, 32, false),
					Rights: memberRights(v.AdminRights), promoterID: v.PromotedBy}
			}
		case *tg.ChannelParticipantCreator:
			if v != nil && v.UserID > 0 {
				ids = append(ids, v.UserID)
				flags[v.UserID] = PeerMember{Admin: true, Owner: true, Rank: profileText(v.Rank, 32, false),
					Rights: memberRights(v.AdminRights)}
			}
		}
	}
	return ids, flags
}
