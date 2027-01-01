package tg

import (
	"context"
	"errors"
	"strconv"

	"github.com/gotd/td/tg"
)

var ErrAdminLog = errors.New("admin log unavailable")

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
	if err != nil || !session.current() {
		return AdminPage{}, nil, ErrAdminLog
	}
	page.Peer = key
	return page, session.current, nil
}

func fetchAdminLog(ctx context.Context, api adminLogRPC, channel tg.InputChannelClass, filter string, before int64) (AdminPage, error) {
	const limit = 50
	if before < 0 || ctx.Err() != nil {
		return AdminPage{}, ErrAdminLog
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
	if err != nil || ctx.Err() != nil || result == nil || len(result.Events) > limit {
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
