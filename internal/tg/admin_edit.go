package tg

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strconv"
	"time"

	"github.com/gotd/td/tg"
)

var ErrAdminEdit = errors.New("administrator edit unavailable")

// ErrAdminBeyondCeiling is the one refusal the reader can act on: the target
// holds a right this account may not grant, which is a fact about that
// administrator rather than about the reader's own rights.
var ErrAdminBeyondCeiling = errors.New("This administrator holds rights you cannot grant.")

// The caller chooses a user from the same live roster that Members displays.
// Ownership and bot management use different workflows.
type AdminEditor struct {
	Peer     string   `json:"peer"`
	User     string   `json:"user"`
	Name     string   `json:"name"`
	Existing bool     `json:"existing"`
	Rank     string   `json:"rank"`
	Rights   []string `json:"rights"`
	Allowed  []string `json:"allowed"`
	Revision string   `json:"revision"`
}

type AdminChange struct {
	Action string
	Rank   string
	Rights []string
}

type adminEditReview struct {
	session     joinRequestSession
	peer, token string
	expires     time.Time
	access      int64
	target      adminTarget
}

type adminTarget struct {
	id, access      int64
	name, rank      string
	joined          int
	found           bool
	existing        bool
	rights, ceiling tg.ChatAdminRights
}

// participantUserID is the account a roster row is about, whatever form it takes.
// It covers every member of the pinned schema's ChannelParticipantClass -
// ChannelParticipant, ChannelParticipantSelf, ChannelParticipantAdmin,
// ChannelParticipantCreator, ChannelParticipantBanned and ChannelParticipantLeft -
// so a schema bump that adds a form is a visible edit here rather than a row that
// silently stops counting. A banned or left row names its user through Peer.
func participantUserID(p tg.ChannelParticipantClass) int64 {
	switch a := p.(type) {
	case *tg.ChannelParticipant:
		if a != nil {
			return a.UserID
		}
	case *tg.ChannelParticipantSelf:
		if a != nil {
			return a.UserID
		}
	case *tg.ChannelParticipantAdmin:
		if a != nil {
			return a.UserID
		}
	case *tg.ChannelParticipantCreator:
		if a != nil {
			return a.UserID
		}
	case *tg.ChannelParticipantBanned:
		if a != nil {
			return peerUserID(a.Peer)
		}
	case *tg.ChannelParticipantLeft:
		if a != nil {
			return peerUserID(a.Peer)
		}
	}
	return 0
}

// userRowID is the same question for the users list, which carries both User and
// UserEmpty in the pinned schema.
func userRowID(u tg.UserClass) int64 {
	switch a := u.(type) {
	case *tg.User:
		if a != nil {
			return a.ID
		}
	case *tg.UserEmpty:
		if a != nil {
			return a.ID
		}
	}
	return 0
}

func peerUserID(p tg.PeerClass) int64 {
	if u, ok := p.(*tg.PeerUser); ok && u != nil {
		return u.UserID
	}
	return 0
}

// adminEligible is the one rule for whether a member's own rows allow the
// administrator editor to act. The roster listing calls it to decide whether to
// offer the entry; the editor calls it before it writes. Whatever it refuses, the
// listing must not offer.
//
// A positive join date is required. Zero or negative means the freshness of the
// row is unknown, and unknown is refused rather than assumed: on a permission
// surface the conservative direction is the only one worth taking, and a control
// never bends a check to match itself.
func adminEligible(u *tg.User, p tg.ChannelParticipantClass) bool {
	if u == nil || u.ID <= 0 || u.Self || u.Bot || u.Min || u.Deleted || u.AccessHash == 0 {
		return false
	}
	if profileText(u.FirstName+" "+u.LastName, 120, false) == "" {
		return false
	}
	// Only two forms can be given or edited: a plain member, and an administrator
	// whose row Telegram says this account may edit. A ban, a departure, the
	// caller's own row and the creator are refused by falling out of this switch.
	switch a := p.(type) {
	case *tg.ChannelParticipant:
		// A paid subscription row cannot be promoted.
		return a != nil && a.UserID == u.ID && a.SubscriptionUntilDate == 0 && a.Date > 0
	case *tg.ChannelParticipantAdmin:
		if a == nil || a.UserID != u.ID || a.Date <= 0 || !a.CanEdit || a.Self {
			return false
		}
		if profileText(a.Rank, 16, false) != a.Rank {
			return false
		}
		// A right this build does not model cannot be preserved on save.
		known := a.AdminRights
		known.Flags = 0
		known.SetFlags()
		return known.Flags == a.AdminRights.Flags
	}
	return false
}

type editAdminRPC interface {
	ChannelsGetChannels(context.Context, []tg.InputChannelClass) (tg.MessagesChatsClass, error)
	ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error)
	ChannelsGetParticipants(context.Context, *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error)
	ChannelsEditAdmin(context.Context, *tg.ChannelsEditAdminRequest) (tg.UpdatesClass, error)
}

// Construct fresh flags on writes. Reusing the wire flags from a previous
// grant would make clearing a permission silently ineffective.
func adminGrantFields(r *tg.ChatAdminRights) map[string]*bool {
	return map[string]*bool{
		"change_info": &r.ChangeInfo, "delete_messages": &r.DeleteMessages, "ban_users": &r.BanUsers,
		"invite_users": &r.InviteUsers, "add_admins": &r.AddAdmins, "post_messages": &r.PostMessages,
		"edit_messages": &r.EditMessages, "pin_messages": &r.PinMessages, "anonymous": &r.Anonymous,
		"manage_call": &r.ManageCall, "manage_topics": &r.ManageTopics, "post_stories": &r.PostStories,
		"edit_stories": &r.EditStories, "delete_stories": &r.DeleteStories, "manage_direct_messages": &r.ManageDirectMessages,
		"manage_ranks": &r.ManageRanks, "manage_welcome_messages": &r.ManageWelcomeMessages,
		"manage_linked_peers": &r.ManageLinkedPeers, "other": &r.Other,
	}
}

func grantCeiling(actor tg.ChannelParticipantClass, channel *tg.Channel, id int64) (tg.ChatAdminRights, bool) {
	var none tg.ChatAdminRights
	if channel == nil || channel.Min || channel.Broadcast == channel.Megagroup {
		return none, false
	}
	grants := tg.ChatAdminRights{
		ChangeInfo: true, DeleteMessages: true, BanUsers: true, InviteUsers: true, AddAdmins: true, ManageWelcomeMessages: true,
		ManageLinkedPeers: true, Other: true,
		PostStories: true, EditStories: true, DeleteStories: true,
		PostMessages: channel.Broadcast, EditMessages: channel.Broadcast, ManageDirectMessages: channel.Broadcast,
		PinMessages: channel.Megagroup, ManageRanks: channel.Megagroup, ManageCall: channel.Megagroup,
		Anonymous: channel.Megagroup, ManageTopics: channel.Megagroup && channel.Forum,
	}
	// Only the creator and an administrator may grant anything; a plain member, a
	// ban, a departure or the caller's own row has no ceiling.
	switch a := actor.(type) {
	case *tg.ChannelParticipantCreator:
		if a == nil || a.UserID != id {
			return none, false
		}
	case *tg.ChannelParticipantAdmin:
		if a == nil || a.UserID != id || !a.AdminRights.AddAdmins {
			return none, false
		}
		own := adminGrantFields(&a.AdminRights)
		for key, field := range adminGrantFields(&grants) {
			*field = *field && *own[key]
		}
	default:
		return none, false
	}
	return grants, true
}

func adminRequest(t adminTarget, change AdminChange) (*tg.ChannelsEditAdminRequest, error) {
	req := &tg.ChannelsEditAdminRequest{UserID: &tg.InputUser{UserID: t.id, AccessHash: t.access}}
	if change.Action == "dismiss" {
		if !t.existing || len(change.Rights) != 0 || change.Rank != "" {
			return nil, ErrAdminEdit
		}
		return req, nil
	}
	if change.Action != "save" || len(change.Rights) == 0 || change.Rank != profileText(change.Rank, 16, false) {
		return nil, ErrAdminEdit
	}
	flags := adminGrantFields(&req.AdminRights)
	ceiling := adminGrantFields(&t.ceiling)
	for _, key := range change.Rights {
		flag := flags[key]
		if flag == nil || *flag || !*ceiling[key] {
			return nil, ErrAdminEdit
		}
		*flag = true
	}
	if t.rank != change.Rank {
		req.SetRank(change.Rank)
	}
	return req, nil
}

func readAdminTarget(ctx context.Context, api editAdminRPC, ch *tg.InputChannel, s joinRequestSession, user string) (adminTarget, error) {
	var none adminTarget
	if ctx.Err() != nil || !s.current() {
		return none, ErrAdminEdit
	}
	me, err := api.ChannelsGetParticipant(ctx, &tg.ChannelsGetParticipantRequest{Channel: ch, Participant: &tg.InputPeerSelf{}})
	if err != nil || me == nil || !s.current() {
		return none, ErrAdminEdit
	}
	// The caller must be the creator or an administrator with add_admins; every
	// other form - a plain member, a self row, a ban, a departure - is refused by
	// the default arm.
	switch a := me.Participant.(type) {
	case *tg.ChannelParticipantAdmin:
		if a == nil || a.UserID != s.selfID || !a.AdminRights.AddAdmins {
			return none, ErrAdminEdit
		}
	case *tg.ChannelParticipantCreator:
		if a == nil || a.UserID != s.selfID {
			return none, ErrAdminEdit
		}
	default:
		return none, ErrAdminEdit
	}
	reply, err := api.ChannelsGetParticipants(ctx, &tg.ChannelsGetParticipantsRequest{Channel: ch, Filter: &tg.ChannelParticipantsRecent{}, Limit: peerMembersLimit})
	page, _ := reply.(*tg.ChannelsChannelParticipants)
	if err != nil || page == nil || len(page.Participants) > peerMembersLimit || !s.current() {
		return none, ErrAdminEdit
	}
	details, err := api.ChannelsGetChannels(ctx, []tg.InputChannelClass{ch})
	if err != nil || details == nil || !s.current() {
		return none, ErrAdminEdit
	}
	var channel *tg.Channel
	for _, raw := range details.GetChats() {
		c, _ := raw.(*tg.Channel)
		if c != nil && c.ID == ch.ChannelID {
			channel = c
		}
	}
	ceiling, ok := grantCeiling(me.Participant, channel, s.selfID)
	if !ok {
		return none, ErrAdminEdit
	}
	// Exactly one user row and one participant row, or nothing: a second entry
	// for the same account, in either list and in any form, is an answer this
	// build does not understand.
	var person *tg.User
	people := 0
	for _, raw := range page.Users {
		if id := userRowID(raw); id <= 0 || "user:"+strconv.FormatInt(id, 10) != user {
			continue
		}
		people++
		// An empty row is a row: it counts for ambiguity, but it describes
		// nothing the editor could act on.
		if u, ok := raw.(*tg.User); ok {
			person = u
		}
	}
	if people != 1 || person == nil || person.ID == s.selfID {
		return none, ErrAdminEdit
	}
	// One user, one row. A second row for the same account in any form - a ban
	// beside a membership, two administrator rows - makes the identity
	// ambiguous, and ambiguous is refused rather than resolved by picking one.
	var row tg.ChannelParticipantClass
	rows := 0
	for _, raw := range page.Participants {
		if participantUserID(raw) != person.ID {
			continue
		}
		rows++
		row = raw
	}
	if rows != 1 || row == nil || !adminEligible(person, row) {
		return none, ErrAdminEdit
	}
	t := adminTarget{
		id: person.ID, access: person.AccessHash,
		name:  profileText(person.FirstName+" "+person.LastName, 120, false),
		found: true, ceiling: ceiling,
	}
	// adminEligible has already refused every other form, so only these two reach
	// this switch.
	switch a := row.(type) {
	case *tg.ChannelParticipant:
		t.joined = a.Date
	case *tg.ChannelParticipantAdmin:
		t.existing, t.joined, t.rank, t.rights = true, a.Date, a.Rank, a.AdminRights
		// The caller's ceiling is a separate question with its own refusal.
		allowed := memberRights(ceiling)
		for _, key := range memberRights(t.rights) {
			if !slices.Contains(allowed, key) {
				return none, ErrAdminBeyondCeiling
			}
		}
	}
	if ctx.Err() != nil || !s.current() {
		return none, ErrAdminEdit
	}
	return t, nil
}

func (m *Manager) ReviewAdmin(ctx context.Context, account, key, user string) (AdminEditor, func() bool, error) {
	s, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(s.selfID, 10) != account {
		return AdminEditor{}, nil, ErrAdminEdit
	}
	ch, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) {
		return AdminEditor{}, nil, ErrAdminEdit
	}
	t, err := readAdminTarget(ctx, s.client.API(), ch.(*tg.InputChannel), s, user)
	if err != nil {
		return AdminEditor{}, nil, err
	}
	r := &adminEditReview{session: s, peer: key, token: rand.Text(), expires: time.Now().Add(2 * time.Minute), access: peer.(*tg.InputPeerChannel).AccessHash, target: t}
	m.mu.Lock()
	if m.client != s.client || m.self != s.self || m.logoutCleanup != 0 || m.state != StateReady || !m.profileVerified.Load() {
		m.mu.Unlock()
		return AdminEditor{}, nil, ErrAdminEdit
	}
	m.adminReview = r
	m.mu.Unlock()
	expiry := r.expires
	time.AfterFunc(time.Until(expiry), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if r := m.adminReview; r != nil && !r.expires.After(expiry) {
			m.adminReview = nil
		}
	})
	current := func() bool {
		if !s.current() {
			return false
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.adminReview == r && time.Now().Before(r.expires)
	}
	return AdminEditor{Peer: key, User: user, Name: t.name, Existing: t.existing, Rank: t.rank, Rights: append([]string{}, memberRights(t.rights)...), Allowed: memberRights(t.ceiling), Revision: r.token}, current, nil
}

func (m *Manager) EditAdmin(ctx context.Context, account, key, user, token string, change AdminChange) error {
	s, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(s.selfID, 10) != account {
		return ErrAdminEdit
	}
	m.mu.Lock()
	r := m.adminReview
	if r == nil || r.peer != key || r.token != token || r.session.client != s.client || r.session.self != s.self || !time.Now().Before(r.expires) || user != "user:"+strconv.FormatInt(r.target.id, 10) {
		m.mu.Unlock()
		return ErrAdminEdit
	}
	m.adminReview = nil
	m.mu.Unlock()
	ch, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) || peer.(*tg.InputPeerChannel).AccessHash != r.access {
		return ErrAdminEdit
	}
	return saveAdmin(ctx, s.client.API(), ch.(*tg.InputChannel), s, user, r.target, change, func() bool {
		_, latest, err := m.channelInputs(key)
		return err == nil && validJoinChannel(latest, key) && latest.(*tg.InputPeerChannel).AccessHash == r.access && time.Now().Before(r.expires)
	})
}
func saveAdmin(ctx context.Context, api editAdminRPC, ch *tg.InputChannel, s joinRequestSession, user string, want adminTarget, change AdminChange, current func() bool) error {
	req, err := adminRequest(want, change)
	if err != nil {
		return err
	}
	fresh, err := readAdminTarget(ctx, api, ch, s, user)
	if err != nil || fresh != want || !current() || !s.current() || ctx.Err() != nil {
		return ErrAdminEdit
	}
	req.Channel = ch
	result, err := api.ChannelsEditAdmin(ctx, req)
	if err != nil || result == nil || !s.current() || ctx.Err() != nil {
		return ErrAdminEdit
	}
	return nil
}
