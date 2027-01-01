package tg

import (
	"context"
	"crypto/rand"
	"errors"
	"strconv"
	"time"

	"github.com/gotd/td/tg"
)

var ErrBanUnavailable = errors.New("member ban could not be verified")

// One listing, bound to the verified client, account, channel and membership.
// The wire format never contains a Telegram access hash.
type BanMember struct {
	Key            string `json:"key"`
	Name           string `json:"name"`
	Username       string `json:"username,omitempty"`
	Revision       string `json:"revision"`
	Until          int    `json:"until,omitempty"`
	userID, access int64
	date           int
	banned         bool
}

type memberBanReview struct {
	defaultRevision string
	session         joinRequestSession
	peer            string
	access          int64
	expires         time.Time
	rows            map[string]BanMember
}

type banRPC interface {
	ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error)
	ChannelsGetParticipants(context.Context, *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error)
	ChannelsEditBanned(context.Context, *tg.ChannelsEditBannedRequest) (tg.UpdatesClass, error)
}

func canBan(ctx context.Context, api banRPC, channel tg.InputChannelClass, s joinRequestSession) bool {
	if !s.current() || ctx.Err() != nil {
		return false
	}
	result, err := api.ChannelsGetParticipant(ctx, &tg.ChannelsGetParticipantRequest{Channel: channel, Participant: &tg.InputPeerSelf{}})
	if err != nil || result == nil || !s.current() || ctx.Err() != nil {
		return false
	}
	// Only the creator and an administrator with ban_users may ban; a plain
	// member, a self row, a ban and a departure all fall through to false.
	switch v := result.Participant.(type) {
	case *tg.ChannelParticipantCreator:
		return v != nil && v.UserID == s.selfID
	case *tg.ChannelParticipantAdmin:
		return v != nil && v.UserID == s.selfID && v.AdminRights.BanUsers
	}
	return false
}

func banMemberRow(p tg.ChannelParticipantClass, users []tg.UserClass, self int64, banned bool) (BanMember, bool) {
	row := BanMember{banned: banned}
	if banned {
		v, _ := p.(*tg.ChannelParticipantBanned)
		if v == nil || !v.BannedRights.ViewMessages || v.BannedRights.UntilDate < 0 {
			return BanMember{}, false
		}
		u, _ := v.Peer.(*tg.PeerUser)
		if u == nil {
			return BanMember{}, false
		}
		row.userID, row.date, row.Until = u.UserID, v.Date, v.BannedRights.UntilDate
	} else {
		// Never replace an existing restriction or touch an admin, owner or paid membership.
		v, _ := p.(*tg.ChannelParticipant)
		if v == nil || v.SubscriptionUntilDate != 0 {
			return BanMember{}, false
		}
		row.userID, row.date = v.UserID, v.Date
	}
	if row.userID <= 0 || row.userID == self || row.date <= 0 {
		return BanMember{}, false
	}
	for _, raw := range users {
		u, _ := raw.(*tg.User)
		if u == nil || u.ID != row.userID {
			continue
		}
		if u.Self || u.Min || u.Deleted || u.AccessHash == 0 || row.access != 0 {
			return BanMember{}, false
		}
		row.access = u.AccessHash
		row.Key = "user:" + strconv.FormatInt(u.ID, 10)
		row.Name = profileText(u.FirstName+" "+u.LastName, 120, false)
		row.Username = profileUsername(u.Username)
	}
	return row, row.access != 0 && (row.Name != "" || row.Username != "")
}

func readBanMembers(ctx context.Context, api banRPC, ch tg.InputChannelClass, s joinRequestSession, banned bool) ([]BanMember, error) {
	if !canBan(ctx, api, ch, s) {
		return nil, ErrBanUnavailable
	}
	req := &tg.ChannelsGetParticipantsRequest{Channel: ch, Filter: &tg.ChannelParticipantsRecent{}, Limit: peerMembersLimit}
	if banned {
		req.Filter = &tg.ChannelParticipantsKicked{}
	}
	raw, err := api.ChannelsGetParticipants(ctx, req)
	page, _ := raw.(*tg.ChannelsChannelParticipants)
	if err != nil || page == nil || len(page.Participants) > peerMembersLimit || !canBan(ctx, api, ch, s) {
		return nil, ErrBanUnavailable
	}
	rows := []BanMember{}
	seen := make(map[int64]bool)
	for _, p := range page.Participants {
		row, ok := banMemberRow(p, page.Users, s.selfID, banned)
		if !ok {
			continue
		}
		if seen[row.userID] {
			return nil, ErrBanUnavailable
		}
		seen[row.userID] = true
		rows = append(rows, row)
	}
	return rows, nil
}

func (m *Manager) BanMembers(ctx context.Context, account, key string, banned bool, defaults *GroupDefaults) ([]BanMember, func() bool, error) {
	s, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(s.selfID, 10) != account {
		return nil, nil, ErrBanUnavailable
	}
	ch, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) {
		return nil, nil, ErrBanUnavailable
	}
	rows, err := readBanMembers(ctx, s.client.API(), ch, s, banned)
	if err != nil {
		return nil, nil, err
	}
	review := &memberBanReview{session: s, peer: key, access: peer.(*tg.InputPeerChannel).AccessHash, expires: time.Now().Add(2 * time.Minute), rows: make(map[string]BanMember)}
	if defaults != nil {
		p, err := m.ChatPeerProfile(ctx, key)
		if err != nil || banned || !p.Live || p.Peer != key || p.GroupDefaults == nil || !s.current() {
			return nil, nil, ErrBanUnavailable
		}
		*defaults = *p.GroupDefaults
		review.defaultRevision = defaults.Revision
	}
	for i, row := range rows {
		token := rand.Text()
		review.rows[token] = row
		rows[i].Revision = token
	}
	m.mu.Lock()
	if m.client != s.client || m.self != s.self || !m.profileVerified.Load() || m.state != StateReady || m.logoutCleanup != 0 || ctx.Err() != nil {
		m.mu.Unlock()
		return nil, nil, ErrBanUnavailable
	}
	m.banReview = review
	m.mu.Unlock()
	// Retain only the latest review. Don't keep the old list alive via
	// the timer when users refresh the roster or switch accounts.
	expiry := review.expires
	time.AfterFunc(time.Until(expiry), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if r := m.banReview; r != nil && !r.expires.After(expiry) {
			m.banReview = nil
		}
	})
	return rows, func() bool { return s.current() && m.banReviewCurrent(review) }, nil
}

func (m *Manager) banReviewCurrent(r *memberBanReview) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.banReview == r && time.Now().Before(r.expires)
}

// An explicit action is required even for a permanent ban.
func ValidBanDecision(action string, hours int) bool {
	return (action == "unban" && hours == 0) || (action == "ban" && (hours == 0 || hours == 1 || hours == 24 || hours == 168 || hours == 720))
}

func (m *Manager) takeBanMember(s joinRequestSession, key, user, revision, action string) (*memberBanReview, BanMember, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.banReview
	if r == nil || r.session.client != s.client || r.session.self != s.self || r.session.selfID != s.selfID || r.peer != key || !time.Now().Before(r.expires) {
		return nil, BanMember{}, false
	}
	row, ok := r.rows[revision]
	if !ok || row.Key != user || row.banned != (action == "unban") || (action == "restrict") != (r.defaultRevision != "") {
		return nil, BanMember{}, false
	}
	delete(r.rows, revision)
	return r, row, true
}

func (m *Manager) DecideMemberBan(ctx context.Context, account, key, user, revision, action string, hours int) (int, error) {
	if !ValidBanDecision(action, hours) {
		return 0, ErrBanUnavailable
	}
	return m.decideMemberPolicy(ctx, account, key, user, revision, action, hours, nil)
}

func (m *Manager) RestrictMember(ctx context.Context, account, key, user, revision string, hours int, deny []string) (int, error) {
	if hours <= 0 || !ValidBanDecision("ban", hours) || len(deny) == 0 {
		return 0, ErrBanUnavailable
	}
	return m.decideMemberPolicy(ctx, account, key, user, revision, "restrict", hours, deny)
}

func (m *Manager) decideMemberPolicy(ctx context.Context, account, key, user, revision, action string, hours int, deny []string) (int, error) {
	s, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(s.selfID, 10) != account {
		return 0, ErrBanUnavailable
	}
	review, row, ok := m.takeBanMember(s, key, user, revision, action)
	if !ok {
		return 0, ErrBanUnavailable
	}
	ch, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) || peer.(*tg.InputPeerChannel).AccessHash != review.access {
		return 0, ErrBanUnavailable
	}
	current := func() bool {
		_, latest, err := m.channelInputs(key)
		return err == nil && validJoinChannel(latest, key) && latest.(*tg.InputPeerChannel).AccessHash == review.access && m.banReviewCurrent(review)
	}
	if action != "restrict" {
		return applyMemberBan(ctx, s.client.API(), ch, s, row, hours, current)
	}
	p, err := m.ChatPeerProfile(ctx, key)
	if err != nil || !p.Live || p.Peer != key || !s.current() {
		return 0, ErrBanUnavailable
	}
	rights, ok := memberRestrictions(p.GroupDefaults, review.defaultRevision, deny)
	if !ok {
		return 0, ErrBanUnavailable
	}
	return applyMemberPolicy(ctx, s.client.API(), ch, s, row, hours, current, rights)
}

// Intersect the explicit denials with the group's current editable defaults.
// Never transmit a read ban, a default-policy replacement or an empty unban.
func memberRestrictions(defaults *GroupDefaults, revision string, deny []string) (tg.ChatBannedRights, bool) {
	if defaults == nil || revision == "" || defaults.Revision != revision || len(deny) == 0 {
		return tg.ChatBannedRights{}, false
	}
	var r tg.ChatBannedRights
	fields := defaultFields(&tg.Channel{Forum: true}, &r)
	for _, k := range deny {
		if fields[k] == nil || !defaults.Allowed[k] {
			return tg.ChatBannedRights{}, false
		}
		*fields[k] = true
		delete(fields, k)
	}
	if r.SendPlain && defaults.Allowed["links"] && !r.EmbedLinks {
		return tg.ChatBannedRights{}, false
	}
	return r, true
}

// applyMemberBan sends one restriction and returns the end it asked for, in
// seconds, or 0 for a ban with no end. Telegram answers the edit with an
// update and not with the resulting participant, so what this reports is what
// was accepted, not what was verified afterwards.
func applyMemberBan(ctx context.Context, api banRPC, ch tg.InputChannelClass, s joinRequestSession, row BanMember, hours int, current func() bool) (int, error) {
	return applyMemberPolicy(ctx, api, ch, s, row, hours, current, tg.ChatBannedRights{ViewMessages: !row.banned})
}

func applyMemberPolicy(ctx context.Context, api banRPC, ch tg.InputChannelClass, s joinRequestSession, row BanMember, hours int, current func() bool, rights tg.ChatBannedRights) (int, error) {
	if row.userID == s.selfID || row.userID <= 0 || row.access == 0 || !current() || !canBan(ctx, api, ch, s) {
		return 0, ErrBanUnavailable
	}
	target := &tg.InputPeerUser{UserID: row.userID, AccessHash: row.access}
	info, err := api.ChannelsGetParticipant(ctx, &tg.ChannelsGetParticipantRequest{Channel: ch, Participant: target})
	if err != nil || info == nil {
		return 0, ErrBanUnavailable
	}
	fresh, ok := banMemberRow(info.Participant, info.Users, s.selfID, row.banned)
	if !ok || fresh != row || !canBan(ctx, api, ch, s) {
		return 0, ErrBanUnavailable
	}
	if !row.banned {
		if hours > 0 {
			until := time.Now().Unix() + int64(hours)*3600
			if until > 1<<31-1 {
				return 0, ErrBanUnavailable
			}
			rights.UntilDate = int(until)
		}
	}
	// Telegram has no conditional edit. Revalidate just before the single
	// write. An unban clears the block and never sends an invitation.
	if !current() || !s.current() || ctx.Err() != nil {
		return 0, ErrBanUnavailable
	}
	result, err := api.ChannelsEditBanned(ctx, &tg.ChannelsEditBannedRequest{Channel: ch, Participant: target, BannedRights: rights})
	if err != nil || result == nil || ctx.Err() != nil || !s.current() || !current() {
		return 0, ErrBanUnavailable
	}
	return rights.UntilDate, nil
}
