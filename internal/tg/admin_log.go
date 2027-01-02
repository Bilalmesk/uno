package tg

import (
	"context"
	"errors"
	"net"
	"strconv"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// ErrAdminLog is the answer that proves nothing: a result that could not be
// trusted, a session that was not the one asked about, or a caller mistake.
// The interface must treat it as unverified - withdraw what it cannot stand
// behind, and never as a statement about what the account may do.
var ErrAdminLog = errors.New("admin log unavailable")

// ErrAdminLogDenied is Telegram's own refusal to this account here. It is the
// only answer that is evidence about authority, and the only one the interface
// may retire a control on.
var ErrAdminLogDenied = errors.New("admin log denied")

// ErrAdminLogRetryable is a request that did not complete - a transport or
// timeout failure, a cancellation, a flood wait. It says nothing about
// authority, so the interface keeps its controls and offers the retry.
var ErrAdminLogRetryable = errors.New("admin log did not complete")

// adminLogDenials are the typed answers that are evidence about this account
// here. Everything else Telegram can say is either transient or proves nothing,
// and the difference matters: a malformed cursor must not withdraw a control,
// and a channel this account is not in must.
var adminLogDenials = map[string]struct{}{
	"CHAT_ADMIN_REQUIRED":  {},
	"CHAT_WRITE_FORBIDDEN": {},
	"CHANNEL_PRIVATE":      {}, // 406: this account is not a participant here
}

// adminLogAnswer is the whole of the rule, in one place: an answer from a
// session that is no longer the one that asked cannot speak for this account,
// whatever its error says. A held old session's transport failure must not
// become a retry the interface acts on.
func adminLogAnswer(err error, current func() bool) error {
	if current == nil || !current() {
		return ErrAdminLog
	}
	if err == nil {
		return nil
	}
	// The fetch has already classified its own failure. Classifying a second
	// time would read a sentinel as an unknown error and turn a denial into
	// "proves nothing", so an answer that is already one of the three is kept
	// as it is - after the owner check, which outranks all three.
	switch {
	case errors.Is(err, ErrAdminLogDenied), errors.Is(err, ErrAdminLogRetryable), errors.Is(err, ErrAdminLog):
		return err
	}
	return adminLogFailure(err)
}

// adminLogCompose is the manager's whole answer once the call has returned: the
// fetch's classification with stale identity on top of it. It is a function so
// the composition can be tested from a raw error through the fetch to the
// answer, rather than each half on its own.
func adminLogCompose(page AdminPage, err error, current func() bool, peer string) (AdminPage, func() bool, error) {
	if current == nil || !current() {
		return AdminPage{}, nil, ErrAdminLog
	}
	if err != nil {
		// The answer is kept with the session it came from, so the route can ask
		// once more at the moment it writes: a denial or a retry that belongs to
		// an owner which retires before the write is a stale status, not an
		// answer for whoever is current now.
		return AdminPage{}, current, adminLogAnswer(err, current)
	}
	page.Peer = peer
	return page, current, nil
}

// adminLogFailure sorts a failed call into the three answers above. Only a
// typed refusal from Telegram is a denial; a request that never arrived, or an
// answer that cannot be trusted, proves nothing about the right to read.
func adminLogFailure(err error) error {
	switch {
	case err == nil:
		return ErrAdminLog
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return ErrAdminLogRetryable
	}
	if wait, ok := tgerr.AsFloodWait(err); ok && wait > 0 {
		return ErrAdminLogRetryable
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return ErrAdminLogRetryable
	}
	if rpcErr, typed := tgerr.As(err); typed && rpcErr != nil {
		switch rpcErr.Code {
		case 420, 500:
			return ErrAdminLogRetryable
		case 400, 403, 406:
			if _, known := adminLogDenials[rpcErr.Type]; known {
				return ErrAdminLogDenied
			}
			// MSG_ID_INVALID, CHANNEL_INVALID and any typed reply we do not
			// know: the call was malformed or the answer is one we cannot read.
			// It proves nothing about the right to read, so it is not a denial.
			return ErrAdminLog
		}
	}
	return ErrAdminLog
}

// Return summaries only. Raw actions can contain deleted messages, locations,
// private invite links and complete user records. Never put them in the store.
type AdminEvent struct {
	Actor string `json:"actor"`
	Date  int    `json:"date"`
	Kind  string `json:"kind"`
}

type AdminPage struct {
	Peer   string       `json:"peer"`
	Events []AdminEvent `json:"events"`
	Before string       `json:"before,omitempty"`
}

type adminLogRPC interface {
	ChannelsGetAdminLog(context.Context, *tg.ChannelsGetAdminLogRequest) (*tg.ChannelsAdminLogResults, error)
}

func (m *Manager) AdminLog(ctx context.Context, account, key, filter string, before int64) (AdminPage, func() bool, error) {
	session, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(session.selfID, 10) != account {
		return AdminPage{}, nil, ErrAdminLog
	}
	channel, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) || !session.current() {
		return AdminPage{}, nil, ErrAdminLog
	}
	// Telegram authorizes each page. Invite rights aren't a prerequisite for log access.
	page, err := fetchAdminLog(ctx, session.client.API(), channel, filter, before)
	// The three answers stay distinct: the route turns them into 403 for a
	// denial, 503 for a request that did not complete, and 502 for anything that
	// proves nothing. Stale identity outranks the error: a failure from a
	// session that is no longer the one asked about cannot be a retry for this
	// account.
	// The whole of the manager's answer is the composition, so there is no second
	// place here that could drop the session on the way back to the route.
	return adminLogCompose(page, err, session.current, key)
}

func fetchAdminLog(ctx context.Context, api adminLogRPC, channel tg.InputChannelClass, filter string, before int64) (AdminPage, error) {
	const limit = 50
	if before < 0 {
		return AdminPage{}, ErrAdminLog
	}
	if ctx.Err() != nil {
		return AdminPage{}, ErrAdminLogRetryable
	}
	req := &tg.ChannelsGetAdminLogRequest{Channel: channel, Limit: limit, MaxID: before}
	switch filter {
	case "all":
	case "rights":
		req.SetEventsFilter(tg.ChannelAdminLogEventsFilter{Ban: true, Unban: true, Kick: true, Unkick: true, Promote: true, Demote: true, EditRank: true})
	case "members":
		req.SetEventsFilter(tg.ChannelAdminLogEventsFilter{Join: true, Leave: true, Invite: true, Invites: true})
	case "messages":
		req.SetEventsFilter(tg.ChannelAdminLogEventsFilter{Pinned: true, Edit: true, Delete: true, Send: true})
	case "calls":
		req.SetEventsFilter(tg.ChannelAdminLogEventsFilter{GroupCall: true})
	default:
		return AdminPage{}, ErrAdminLog
	}
	result, err := api.ChannelsGetAdminLog(ctx, req)
	if err != nil {
		return AdminPage{}, adminLogFailure(err)
	}
	if ctx.Err() != nil {
		return AdminPage{}, ErrAdminLogRetryable
	}
	if result == nil || len(result.Events) > limit {
		return AdminPage{}, ErrAdminLog
	}
	names := make(map[int64]string)
	for _, raw := range result.Users {
		if user, ok := raw.(*tg.User); ok && user != nil && user.ID > 0 && !user.Deleted && !user.Min {
			names[user.ID] = profileText(user.FirstName+" "+user.LastName, 120, false)
		}
	}
	page := AdminPage{Events: make([]AdminEvent, 0, len(result.Events))}
	var oldest int64
	for _, e := range result.Events {
		if e.ID <= 0 || e.Date <= 0 || e.Action == nil || (oldest != 0 && e.ID >= oldest) || (before != 0 && e.ID >= before) {
			return AdminPage{}, ErrAdminLog
		}
		oldest = e.ID
		page.Events = append(page.Events, AdminEvent{Actor: names[e.UserID], Date: e.Date, Kind: adminActionKind(e.Action)})
	}
	if len(page.Events) == limit {
		page.Before = strconv.FormatInt(oldest, 10)
	}
	return page, nil
}

func adminActionKind(action tg.ChannelAdminLogEventActionClass) string {
	switch action.(type) {
	case *tg.ChannelAdminLogEventActionParticipantToggleAdmin:
		return "admin"
	case *tg.ChannelAdminLogEventActionParticipantToggleBan:
		return "restriction"
	case *tg.ChannelAdminLogEventActionDefaultBannedRights:
		return "defaults"
	case *tg.ChannelAdminLogEventActionParticipantEditRank:
		return "rank"
	case *tg.ChannelAdminLogEventActionParticipantJoin:
		return "join"
	case *tg.ChannelAdminLogEventActionParticipantLeave:
		return "leave"
	case *tg.ChannelAdminLogEventActionParticipantInvite:
		return "invite"
	case *tg.ChannelAdminLogEventActionParticipantJoinByInvite:
		return "via_link"
	case *tg.ChannelAdminLogEventActionParticipantJoinByRequest:
		return "via_request"
	case *tg.ChannelAdminLogEventActionExportedInviteRevoke:
		return "revoke"
	case *tg.ChannelAdminLogEventActionExportedInviteEdit:
		return "edit_link"
	case *tg.ChannelAdminLogEventActionExportedInviteDelete:
		return "delete_link"
	case *tg.ChannelAdminLogEventActionStartGroupCall:
		return "start"
	case *tg.ChannelAdminLogEventActionDiscardGroupCall:
		return "end"
	case *tg.ChannelAdminLogEventActionParticipantMute:
		return "mute"
	case *tg.ChannelAdminLogEventActionParticipantUnmute:
		return "unmute"
	case *tg.ChannelAdminLogEventActionToggleGroupCallSetting, *tg.ChannelAdminLogEventActionParticipantVolume:
		return "call_setting"
	case *tg.ChannelAdminLogEventActionEditMessage:
		return "edit"
	case *tg.ChannelAdminLogEventActionSendMessage:
		return "send"
	case *tg.ChannelAdminLogEventActionDeleteMessage:
		return "delete"
	case *tg.ChannelAdminLogEventActionUpdatePinned:
		return "pin"
	case *tg.ChannelAdminLogEventActionStopPoll:
		return "poll"
	case *tg.ChannelAdminLogEventActionCreateTopic, *tg.ChannelAdminLogEventActionEditTopic, *tg.ChannelAdminLogEventActionPinTopic, *tg.ChannelAdminLogEventActionDeleteTopic:
		return "topic"
	case *tg.ChannelAdminLogEventActionChangeTitle:
		return "title"
	case *tg.ChannelAdminLogEventActionChangePhoto:
		return "photo"
	case *tg.ChannelAdminLogEventActionChangeAbout:
		return "about"
	case *tg.ChannelAdminLogEventActionChangeUsername, *tg.ChannelAdminLogEventActionChangeUsernames:
		return "username"
	default:
		return "other"
	}
}
