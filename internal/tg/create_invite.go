package tg

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/gotd/td/tg"
)

// InviteOptions describes one new, additional invite. Never rotate or
// revoke the channel's existing primary link as a side effect.
type InviteOptions struct {
	Title    string
	Hours    int
	Uses     int
	Approval bool
}

func (o InviteOptions) Valid() bool {
	return (o.Hours == 0 || o.Hours == 1 || o.Hours == 24 || o.Hours == 168) &&
		o.Uses >= 0 && o.Uses <= 99999 && (!o.Approval || o.Uses == 0) &&
		profileText(o.Title, 32, false) == o.Title
}

var ErrInviteNotConfirmed = errors.New("invite creation could not be confirmed")

func (m *Manager) CreateInvite(ctx context.Context, account, key string, opts InviteOptions) (string, error) {
	session, err := m.joinRequestSession()
	if err != nil || strconv.FormatInt(session.selfID, 10) != account || !opts.Valid() {
		return "", ErrMessageActionStale
	}
	channel, peer, err := m.channelInputs(key)
	if err != nil || !validJoinChannel(peer, key) {
		return "", ErrMessageActionStale
	}
	return exportInvite(ctx, session.client.API(), session, channel, peer, opts)
}

type inviteExporter interface {
	joinRequestRPC
	MessagesExportChatInvite(context.Context, *tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error)
}

func exportInvite(ctx context.Context, api inviteExporter, session joinRequestSession, channel tg.InputChannelClass, peer tg.InputPeerClass, opts InviteOptions) (string, error) {
	if !opts.Valid() || !session.current() || ctx.Err() != nil {
		return "", ErrMessageActionStale
	}
	admin, err := channelAdmin(ctx, api, channel, session.selfID)
	if err != nil {
		return "", ErrInviteNotConfirmed
	}
	if !admin {
		return "", ErrJoinRequestsNotAdmin
	}
	req := &tg.MessagesExportChatInviteRequest{Peer: peer}
	if opts.Title != "" {
		req.SetTitle(opts.Title)
	}
	if opts.Hours > 0 {
		expires := time.Now().Unix() + int64(opts.Hours)*3600
		if expires > 1<<31-1 {
			return "", ErrMessageActionStale
		}
		req.SetExpireDate(int(expires))
	}
	if opts.Uses > 0 {
		req.SetUsageLimit(opts.Uses)
	}
	if opts.Approval {
		req.SetRequestNeeded(true)
	}
	if !session.current() || ctx.Err() != nil {
		return "", ErrMessageActionStale
	}
	// Do not retry an ambiguous result or return the underlying RPC error.
	result, err := api.MessagesExportChatInvite(ctx, req)
	link, _ := result.(*tg.ChatInviteExported)
	if err != nil || !session.current() || ctx.Err() != nil || link == nil || link.Revoked || link.Permanent ||
		link.AdminID != session.selfID || link.RequestNeeded != opts.Approval ||
		link.ExpireDate != req.ExpireDate || link.UsageLimit != opts.Uses || link.Title != opts.Title {
		return "", ErrInviteNotConfirmed
	}
	code, ok := strings.CutPrefix(link.Link, "https://t.me/+")
	if !ok || len(code) > 256 || !linkToken.MatchString(code) {
		return "", ErrInviteNotConfirmed
	}
	return link.Link, nil
}
