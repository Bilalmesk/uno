package tg

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/gotd/td/telegram"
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
	Revision    string `json:"revision,omitempty"`
	accessHash  int64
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
	ErrJoinRequestStale               = errors.New("That request is no longer waiting.")
	ErrJoinRequestsIncomplete         = errors.New("Uno could not verify the complete current join-request list.")
	ErrJoinRequestDecisionUnavailable = errors.New("Reload the pending requests to verify this selection. No decision was sent.")
)

// joinRequestRPC is the live read surface.
type joinRequestRPC interface {
	ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error)
	MessagesGetChatInviteImporters(context.Context, *tg.MessagesGetChatInviteImportersRequest) (*tg.MessagesChatInviteImporters, error)
}

type joinRequestSession struct {
	client  *telegram.Client
	self    *Self
	selfID  int64
	current func() bool
}

func (m *Manager) joinRequestSession() (joinRequestSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil || m.self.ID <= 0 || m.logoutCleanup != 0 ||
		!m.profileVerified.Load() {
		return joinRequestSession{}, ErrMessageActionOffline
	}
	// setSelf replaces this object when Uno verifies a sign-in, even when
	// the Client and numeric ID match. A gotd transport reconnect is not
	// itself a new sign-in; both Telegram admin checks are live RPCs.
	client, self := m.client, m.self
	return joinRequestSession{client: client, self: self, selfID: self.ID, current: func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.state == StateReady && m.client == client && m.self == self && m.logoutCleanup == 0 && m.profileVerified.Load()
	}}, nil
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
func channelAdmin(ctx context.Context, api joinRequestRPC, channel tg.InputChannelClass, selfID int64) (bool, error) {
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
		return record != nil && record.UserID == selfID, nil
	case *tg.ChannelParticipantAdmin:
		if record == nil || record.UserID != selfID {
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
// On success it also returns a local-session check for the response handoff.
func (m *Manager) JoinRequests(ctx context.Context, expectedAccount, channelKey string) ([]JoinRequestInfo, func() bool, error) {
	session, err := m.joinRequestSession()
	if err != nil {
		return nil, nil, err
	}
	if strconv.FormatInt(session.selfID, 10) != expectedAccount {
		return nil, nil, ErrMessageActionStale
	}
	channel, peer, err := m.channelInputs(channelKey)
	if err != nil {
		return nil, nil, err
	}
	if !validJoinChannel(peer, channelKey) {
		return nil, nil, ErrMessageActionStale
	}
	rows, err := verifiedJoinRequests(ctx, session, channel, peer)
	if err != nil {
		return nil, nil, err
	}
	// Only the latest complete list can authorize a decision. Keep opaque
	// one-use handles and fingerprints in memory, never applicant records.
	review := &joinRequestReview{
		client:     session.client,
		self:       session.self,
		channel:    channelKey,
		access:     peer.(*tg.InputPeerChannel).AccessHash,
		expires:    time.Now().Add(5 * time.Minute),
		selections: make(map[string][32]byte),
	}
	for i := range rows {
		if rows[i].accessHash == 0 {
			continue // display-only when Telegram omitted the full input user
		}
		token := rand.Text()
		review.selections[token] = joinFingerprint(rows[i])
		rows[i].Revision = token
	}
	m.mu.Lock()
	if ctx.Err() != nil || m.client != session.client || m.self != session.self || m.state != StateReady || m.logoutCleanup != 0 || !m.profileVerified.Load() {
		m.mu.Unlock()
		return nil, nil, ErrMessageActionStale
	}
	m.joinReview = review
	m.mu.Unlock()
	return rows, func() bool {
		return session.current() && m.reviewCurrent(review)
	}, nil
}

func validJoinChannel(peer tg.InputPeerClass, key string) bool {
	ch, ok := peer.(*tg.InputPeerChannel)
	return ok && ch != nil && ch.ChannelID > 0 && ch.AccessHash != 0 && folderPeerKey(ch, 0) == key
}

func verifiedJoinRequests(ctx context.Context, session joinRequestSession, channel tg.InputChannelClass, peer tg.InputPeerClass) ([]JoinRequestInfo, error) {
	checkAdmin := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !session.current() {
			return ErrMessageActionStale
		}
		admin, err := channelAdmin(ctx, session.client.API(), channel, session.selfID)
		if err != nil {
			return joinRequestError(err)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !session.current() {
			return ErrMessageActionStale
		}
		if !admin {
			return ErrJoinRequestsNotAdmin
		}
		return nil
	}
	if err := checkAdmin(); err != nil {
		return nil, err
	}
	rows, err := listJoinRequests(ctx, session.client.API(), peer)
	if err != nil {
		return nil, err
	}
	// The pages may have taken several RPCs. Recheck current authority
	// before allowing that data to be returned.
	if err := checkAdmin(); err != nil {
		return nil, err
	}
	return rows, nil
}

// listJoinRequests requires a consistent reported total and unique pending
// rows. Telegram does not give an atomic snapshot across pages: detectable
// changes or truncation make the bounded listing unavailable.
func listJoinRequests(ctx context.Context, api joinRequestRPC, peer tg.InputPeerClass) ([]JoinRequestInfo, error) {
	out := []JoinRequestInfo{}
	seen := make(map[int64]bool)
	var offsetDate, want int
	var offsetUser tg.InputUserClass = &tg.InputUserEmpty{}
	for page := 0; page < joinRequestMaxPages; page++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		reply, err := api.MessagesGetChatInviteImporters(ctx, &tg.MessagesGetChatInviteImportersRequest{
			Requested:  true,
			Peer:       peer,
			OffsetDate: offsetDate,
			OffsetUser: offsetUser,
			Limit:      joinRequestPageSize,
		})
		if err != nil {
			return nil, joinRequestError(err)
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if reply == nil || len(reply.Importers) > joinRequestPageSize {
			return nil, ErrJoinRequestsIncomplete
		}
		if page == 0 {
			want = reply.Count
		}
		if want < 0 || want > joinRequestPageSize*joinRequestMaxPages || reply.Count != want {
			return nil, ErrJoinRequestsIncomplete
		}
		rows := joinRequestsFromTL(reply)
		if len(rows) != len(reply.Importers) || len(out)+len(rows) > want {
			return nil, ErrJoinRequestsIncomplete
		}
		for _, info := range rows {
			if seen[info.UserID] {
				return nil, ErrJoinRequestsIncomplete
			}
			seen[info.UserID] = true
			out = append(out, info)
		}
		if len(out) == want {
			return out, nil
		}
		date, user, ok := joinRequestOffset(reply)
		if !ok {
			return nil, ErrJoinRequestsIncomplete
		}
		offsetDate, offsetUser = date, user
	}
	return nil, ErrJoinRequestsIncomplete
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
		if user, ok := class.(*tg.User); ok && user != nil && user.ID == last.UserID && !user.Min && !user.Deleted {
			access = user.AccessHash
			break
		}
	}
	// Telegram can leave the last importer out of the answer's own users, and a
	// zero access hash is not a cursor: asking with it fails as a bad gateway.
	// Without a usable cursor an incomplete listing cannot replace local data.
	if access == 0 {
		return 0, nil, false
	}
	return last.Date, &tg.InputUser{UserID: last.UserID, AccessHash: access}, true
}

type joinRequestReview struct {
	client     *telegram.Client
	self       *Self
	channel    string
	access     int64
	expires    time.Time
	selections map[string][32]byte
}

func joinFingerprint(row JoinRequestInfo) [32]byte {
	row.Revision = ""
	// The public fields include the applicant, request date and displayed
	// details. Include the live input identity without serializing it to HTTP.
	data, _ := json.Marshal(struct {
		JoinRequestInfo
		Access int64
	}{row, row.accessHash})
	return sha256.Sum256(data)
}

func (m *Manager) reviewCurrent(review *joinRequestReview) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.joinReview == review && time.Now().Before(review.expires)
}

// DecideJoinRequest rechecks a complete listing and both admin checks. The
// final Telegram call accepts only peer and user, so this is a last live
// check, not an atomic server-side comparison. Never retry a mutation.
func (m *Manager) DecideJoinRequest(ctx context.Context, account, key, user, revision string, approve bool) error {
	session, err := m.joinRequestSession()
	if err != nil {
		return err
	}
	if strconv.FormatInt(session.selfID, 10) != account {
		return ErrMessageActionStale
	}
	m.mu.Lock()
	review := m.joinReview
	if review == nil || review.client != session.client || review.self != session.self || review.channel != key || !time.Now().Before(review.expires) {
		m.mu.Unlock()
		return ErrJoinRequestDecisionUnavailable
	}
	want, ok := review.selections[revision]
	delete(review.selections, revision)
	m.mu.Unlock()
	if !ok {
		return ErrJoinRequestDecisionUnavailable
	}
	channel, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) || peer.(*tg.InputPeerChannel).AccessHash != review.access {
		return ErrMessageActionStale
	}
	rows, err := verifiedJoinRequests(ctx, session, channel, peer)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.UserKey != user || row.accessHash == 0 || joinFingerprint(row) != want {
			continue
		}
		_, latest, err := m.channelInputs(key)
		if err != nil || !validJoinChannel(latest, key) || latest.(*tg.InputPeerChannel).AccessHash != review.access ||
			ctx.Err() != nil || !session.current() || !m.reviewCurrent(review) {
			return ErrMessageActionStale
		}
		result, err := session.client.API().MessagesHideChatJoinRequest(ctx, &tg.MessagesHideChatJoinRequestRequest{
			Peer: latest, UserID: &tg.InputUser{UserID: row.UserID, AccessHash: row.accessHash}, Approved: approve,
		})
		if err != nil {
			return joinRequestError(err)
		}
		if result == nil || ctx.Err() != nil || !session.current() || m.handleRawUpdates(ctx, result) != nil {
			return ErrMessageActionUnconfirmed
		}
		return nil
	}
	return ErrJoinRequestStale
}

// joinRequestsFromTL keeps the people whose request is still waiting. The list
// can carry importers who were already approved, and a card that offered a
// decision on one of those would be offering a stale action.
func joinRequestsFromTL(importers *tg.MessagesChatInviteImporters) []JoinRequestInfo {
	names := map[int64]*tg.User{}
	for _, class := range importers.Users {
		if user, ok := class.(*tg.User); ok && user != nil {
			if _, exists := names[user.ID]; exists {
				names[user.ID] = nil
			} else {
				names[user.ID] = user
			}
		}
	}
	out := make([]JoinRequestInfo, 0, len(importers.Importers))
	for _, importer := range importers.Importers {
		if !importer.Requested || importer.ApprovedBy != 0 || importer.UserID <= 0 || importer.Date <= 0 {
			continue
		}
		info := JoinRequestInfo{
			UserKey:     "user:" + strconv.FormatInt(importer.UserID, 10),
			UserID:      importer.UserID,
			About:       importer.About,
			RequestedAt: int64(importer.Date),
		}
		if user := names[importer.UserID]; user != nil {
			if !user.Min && !user.Deleted {
				info.accessHash = user.AccessHash
			}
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
