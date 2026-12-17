package tg

import (
	"context"
	"errors"
	"strconv"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// JoinRequestInfo is one person waiting to be let into a channel.
//
// It is what an admin needs to decide: who is asking, what they are called, and
// when they asked. Nothing here decides anything; the boundary does.
type JoinRequestInfo struct {
	UserKey     string `json:"user_key"`
	UserID      int64  `json:"user_id"`
	Name        string `json:"name"`
	Username    string `json:"username"`
	About       string `json:"about,omitempty"`
	RequestedAt int64  `json:"requested_at"`
}

var (
	// ErrJoinRequestsNotAdmin is the answer to a channel this account does not
	// administer. The check is Telegram's, not the caller's.
	ErrJoinRequestsNotAdmin = errors.New("Only an admin of this channel can see who is waiting.")
	// ErrJoinRequestsUnavailable covers a peer that is not a channel, or a
	// channel whose requests Telegram will not list.
	ErrJoinRequestsUnavailable = errors.New("That channel's join requests are not available.")
	// ErrJoinRequestStale is a decision about a request that is no longer
	// waiting: someone else answered it, or the person withdrew it.
	ErrJoinRequestStale = errors.New("That request is no longer waiting.")
)

// joinRequestRPC is only what this file needs, so a test can drive it without a
// session.
type joinRequestRPC interface {
	ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error)
	MessagesGetChatInviteImporters(context.Context, *tg.MessagesGetChatInviteImportersRequest) (*tg.MessagesChatInviteImporters, error)
	MessagesHideChatJoinRequest(context.Context, *tg.MessagesHideChatJoinRequestRequest) (tg.UpdatesClass, error)
}

func (m *Manager) joinRequestClient() (joinRequestRPC, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil {
		return nil, "", ErrMessageActionOffline
	}
	return m.client.API(), strconv.FormatInt(m.self.ID, 10), nil
}

// channelInputs turns a channel key into the two input forms the calls need.
// A peer that is not a channel has no join requests, so it is refused here
// rather than sent to Telegram to be refused there.
func (m *Manager) channelInputs(key string) (tg.InputChannelClass, tg.InputPeerClass, error) {
	peer, err := m.inputPeer(key)
	if err != nil {
		return nil, nil, ErrMessageActionStale
	}
	channel, ok := peer.(*tg.InputPeerChannel)
	if !ok || channel == nil {
		return nil, nil, ErrJoinRequestsUnavailable
	}
	return &tg.InputChannel{ChannelID: channel.ChannelID, AccessHash: channel.AccessHash}, peer, nil
}

// channelAdmin asks Telegram whether this account administers the channel, and
// with which rights. The request cannot say so: only the participant record can,
// and a right this build does not see is a right it does not have.
func channelAdmin(ctx context.Context, api joinRequestRPC, channel tg.InputChannelClass) (bool, error) {
	participant, err := api.ChannelsGetParticipant(ctx, &tg.ChannelsGetParticipantRequest{
		Channel:     channel,
		Participant: &tg.InputPeerSelf{},
	})
	if err != nil {
		return false, err
	}
	if participant == nil {
		return false, ErrJoinRequestsUnavailable
	}
	switch record := participant.Participant.(type) {
	case *tg.ChannelParticipantCreator:
		return true, nil
	case *tg.ChannelParticipantAdmin:
		if record == nil {
			return false, nil
		}
		// invite_users is the right that governs join requests: the creator
		// holds it implicitly, an admin has to have been given it.
		return record.AdminRights.InviteUsers, nil
	}
	return false, nil
}

// JoinRequests lists the people waiting to be let into a channel this account
// administers. Telegram's refusal is the answer: nothing here retries a refusal.
func (m *Manager) JoinRequests(ctx context.Context, expectedAccount, channelKey string) ([]JoinRequestInfo, error) {
	api, account, err := m.joinRequestClient()
	if err != nil {
		return nil, err
	}
	if account != expectedAccount {
		return nil, ErrMessageActionStale
	}
	channel, peer, err := m.channelInputs(channelKey)
	if err != nil {
		return nil, err
	}
	admin, err := channelAdmin(ctx, api, channel)
	if err != nil {
		return nil, joinRequestError(err)
	}
	if !admin {
		return nil, ErrJoinRequestsNotAdmin
	}
	return listJoinRequests(ctx, api, peer)
}

// listJoinRequests reads every page of a channel's waiting requests. It is its
// own function so the paging can be driven without a session.
func listJoinRequests(ctx context.Context, api joinRequestRPC, peer tg.InputPeerClass) ([]JoinRequestInfo, error) {
	importers, err := api.MessagesGetChatInviteImporters(ctx, &tg.MessagesGetChatInviteImportersRequest{
		Requested: true,
		Peer:      peer,
		Limit:     joinRequestPageSize,
	})
	if err != nil {
		return nil, joinRequestError(err)
	}
	if importers == nil {
		return nil, ErrJoinRequestsUnavailable
	}
	// One answer holds at most a page, and a channel can have more people
	// waiting than that. The cache replaces the whole set, so a partial read
	// would rewrite it as if it were the set: page until Telegram runs out.
	out := joinRequestsFromTL(importers)
	seen := make(map[int64]bool, len(out))
	for _, info := range out {
		seen[info.UserID] = true
	}
	want := importers.Count
	for page := 1; page < joinRequestMaxPages; page++ {
		if len(importers.Importers) == 0 || len(importers.Importers) < joinRequestPageSize {
			break
		}
		date, user, ok := joinRequestOffset(importers)
		if !ok {
			break
		}
		next, err := api.MessagesGetChatInviteImporters(ctx, &tg.MessagesGetChatInviteImportersRequest{
			Requested:  true,
			Peer:       peer,
			Limit:      joinRequestPageSize,
			OffsetDate: date,
			OffsetUser: user,
		})
		if err != nil {
			return nil, joinRequestError(err)
		}
		if next == nil {
			break
		}
		importers = next
		added := 0
		for _, info := range joinRequestsFromTL(next) {
			if seen[info.UserID] {
				continue
			}
			seen[info.UserID] = true
			out = append(out, info)
			added++
		}
		// A page that adds nobody is Telegram repeating itself, which is the end.
		if added == 0 || (want > 0 && len(out) >= want) {
			break
		}
	}
	return out, nil
}

// joinRequestPageSize is what Telegram returns in one answer, and the bound on
// how many answers the listing will read: 20 pages is 2000 people waiting, and a
// channel past that is not a case worth an unbounded loop in a request handler.
const (
	joinRequestPageSize = 100
	joinRequestMaxPages = 20
)

// joinRequestOffset is the cursor for the next page: the date of the last
// importer on this one, and the input form of that person, whose access hash
// only this answer carries.
func joinRequestOffset(importers *tg.MessagesChatInviteImporters) (int, tg.InputUserClass, bool) {
	if importers == nil || len(importers.Importers) == 0 {
		return 0, nil, false
	}
	last := importers.Importers[len(importers.Importers)-1]
	var access int64
	for _, class := range importers.Users {
		if user, ok := class.(*tg.User); ok && user != nil && user.ID == last.UserID {
			access = user.AccessHash
			break
		}
	}
	// Telegram can leave the last importer out of the answer's own users, and a
	// zero access hash is not a cursor: asking with it fails as a bad gateway.
	// Ending the listing with what we already have is the truthful answer.
	if access == 0 {
		return 0, nil, false
	}
	return last.Date, &tg.InputUser{UserID: last.UserID, AccessHash: access}, true
}

// DecideJoinRequest lets one person in or refuses them. The admin check runs
// again here: a decision is the irreversible half, and the right can be taken
// away between the list and the click.
func (m *Manager) DecideJoinRequest(ctx context.Context, expectedAccount, channelKey, userKey string, approve bool) error {
	api, account, err := m.joinRequestClient()
	if err != nil {
		return err
	}
	if account != expectedAccount {
		return ErrMessageActionStale
	}
	channel, peer, err := m.channelInputs(channelKey)
	if err != nil {
		return err
	}
	user, err := m.channelUser(userKey)
	if err != nil {
		return err
	}
	admin, err := channelAdmin(ctx, api, channel)
	if err != nil {
		return joinRequestError(err)
	}
	if !admin {
		return ErrJoinRequestsNotAdmin
	}
	_, err = api.MessagesHideChatJoinRequest(ctx, &tg.MessagesHideChatJoinRequestRequest{
		Approved: approve,
		Peer:     peer,
		UserID:   user,
	})
	if err != nil {
		return joinRequestError(err)
	}
	return nil
}

// channelUser is the input form a decision names the person by.
func (m *Manager) channelUser(key string) (tg.InputUserClass, error) {
	peer, err := m.inputPeer(key)
	if err != nil {
		return nil, ErrMessageActionStale
	}
	user, ok := peer.(*tg.InputPeerUser)
	if !ok || user == nil {
		return nil, ErrMessageActionStale
	}
	return &tg.InputUser{UserID: user.UserID, AccessHash: user.AccessHash}, nil
}

// joinRequestsFromTL keeps the people whose request is still waiting. The list
// can carry importers who were already approved, and a card that offered a
// decision on one of those would be offering a stale action.
func joinRequestsFromTL(importers *tg.MessagesChatInviteImporters) []JoinRequestInfo {
	names := map[int64]*tg.User{}
	for _, class := range importers.Users {
		if user, ok := class.(*tg.User); ok && user != nil {
			names[user.ID] = user
		}
	}
	out := make([]JoinRequestInfo, 0, len(importers.Importers))
	for _, importer := range importers.Importers {
		if !importer.Requested && importer.ApprovedBy != 0 {
			continue
		}
		info := JoinRequestInfo{
			UserKey:     "user:" + strconv.FormatInt(importer.UserID, 10),
			UserID:      importer.UserID,
			About:       importer.About,
			RequestedAt: int64(importer.Date),
		}
		if user, ok := names[importer.UserID]; ok {
			info.Name = userName(user)
			info.Username = user.Username
		}
		out = append(out, info)
	}
	return out
}

// userName is what a person is called, in the order Telegram's own clients use.
func userName(user *tg.User) string {
	if user == nil {
		return ""
	}
	if user.FirstName != "" || user.LastName != "" {
		return joinNonEmpty(user.FirstName, " ", user.LastName)
	}
	return user.Username
}

func joinNonEmpty(first, sep, second string) string {
	if second == "" {
		return first
	}
	if first == "" {
		return second
	}
	return first + sep + second
}

// joinRequestError maps Telegram's refusals to the answers the page can show,
// and keeps the rest as the human error the rest of the app uses.
func joinRequestError(err error) error {
	switch {
	case err == nil:
		return nil
	case tgerr.Is(err, "CHAT_ADMIN_REQUIRED"), tgerr.Is(err, "CHAT_ADMIN_INVITE_REQUIRED"):
		return ErrJoinRequestsNotAdmin
	case tgerr.Is(err, "HIDE_REQUESTER_MISSING"):
		return ErrJoinRequestStale
	case tgerr.Is(err, "CHANNEL_PRIVATE"), tgerr.Is(err, "CHANNEL_INVALID"):
		return ErrJoinRequestsUnavailable
	}
	return humanError(err)
}
