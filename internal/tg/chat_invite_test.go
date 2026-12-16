package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

type inviteFixture struct {
	t                 *testing.T
	checked           tg.ChatInviteClass
	checkErr, joinErr error
	joined            tg.MessagesChatInviteJoinResultClass
	checks, joins     int
	onCheck, onJoin   func()
}

func (f *inviteFixture) MessagesCheckChatInvite(_ context.Context, hash string) (tg.ChatInviteClass, error) {
	f.t.Helper()
	if hash != "SyntheticInvite" {
		f.t.Fatal("the checked invite was not the exact fixture")
	}
	f.checks++
	if f.onCheck != nil {
		f.onCheck()
	}
	return f.checked, f.checkErr
}

func (f *inviteFixture) MessagesImportChatInvite(_ context.Context, hash string) (tg.MessagesChatInviteJoinResultClass, error) {
	f.t.Helper()
	if hash != "SyntheticInvite" || f.checks != 1 {
		f.t.Fatal("join was not preceded by a check of the same invite")
	}
	f.joins++
	if f.onJoin != nil {
		f.onJoin()
	}
	return f.joined, f.joinErr
}

func TestChatInvitePreviewAndExplicitJoin(t *testing.T) {
	joinOK := &tg.MessagesChatInviteJoinResultOk{Updates: &tg.UpdatesTooLong{}}
	group := ChatInvitePreview{Title: "Example Group", Type: "group"}
	request := ChatInvitePreview{Title: "Example Group", Type: "group", RequestNeeded: true}
	channel := ChatInvitePreview{Title: "Example Channel", Type: "channel"}
	for _, tc := range []struct {
		name      string
		checked   tg.ChatInviteClass
		confirmed *ChatInvitePreview
		joined    tg.MessagesChatInviteJoinResultClass
		checkErr  error
		joinErr   error
		want      *ChatInvitePreview
		member    string
		status    string
		attempts  int
		err       error
	}{
		{name: "normal group preview does not write", checked: &tg.ChatInvite{Title: " Example Group "}, want: &group},
		{name: "channel preview does not write", checked: &tg.ChatInvite{Title: "Example Channel", Channel: true, Broadcast: true}, want: &channel},
		{name: "approval preview does not write", checked: &tg.ChatInvite{Title: "Example Group", Channel: true, Megagroup: true, RequestNeeded: true}, want: &request},
		{name: "member opens without importing", checked: &tg.ChatInviteAlready{Chat: &tg.Channel{ID: 9, AccessHash: 123}}, member: "channel:9"},
		{name: "legacy member opens without importing", checked: &tg.ChatInviteAlready{Chat: &tg.Chat{ID: 5}}, member: "chat:5"},
		{name: "left channel cannot open as member", checked: &tg.ChatInviteAlready{Chat: &tg.Channel{ID: 9, AccessHash: 123, Left: true}}, err: errInviteUnavailable},
		{name: "partial channel cannot open as member", checked: &tg.ChatInviteAlready{Chat: &tg.Channel{ID: 9, AccessHash: 123, Min: true}}, err: errInviteUnavailable},
		{name: "forbidden chat cannot open as member", checked: &tg.ChatInviteAlready{Chat: &tg.ChatForbidden{ID: 9}}, err: errInviteUnavailable},
		{name: "channel needs valid live access", checked: &tg.ChatInviteAlready{Chat: &tg.Channel{ID: 9}}, err: errInviteUnavailable},
		{name: "peek is not membership", checked: &tg.ChatInvitePeek{Chat: &tg.Channel{ID: 9, AccessHash: 123}}, err: errInviteUnavailable},
		{name: "paid link never imports", checked: &tg.ChatInvite{Title: "Example Group", SubscriptionFormID: 5}, confirmed: &group, err: errInvitePaid},
		{name: "named explicit join", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, joined: joinOK, status: "joined", attempts: 1},
		{name: "admin request is not success", checked: &tg.ChatInvite{Title: "Example Group", RequestNeeded: true}, confirmed: &request, joinErr: tgerr.New(400, "INVITE_REQUEST_SENT"), status: "pending", attempts: 1},
		{name: "changed approval mode never imports", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &request, err: errInviteChanged},
		{name: "changed name never imports", checked: &tg.ChatInvite{Title: "Different Group"}, confirmed: &group, err: errInviteChanged},
		{name: "changed chat type never imports", checked: &tg.ChatInvite{Title: "Example Group", Broadcast: true}, confirmed: &group, err: errInviteChanged},
		{name: "expired invite before preview", checkErr: tgerr.New(406, "INVITE_HASH_EXPIRED"), err: errInviteExpired},
		{name: "expired invite after explicit click", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, joinErr: tgerr.New(406, "INVITE_HASH_EXPIRED"), attempts: 1, err: errInviteExpired},
		{name: "stars payment refusal", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, joinErr: tgerr.New(400, "STARS_PAYMENT_REQUIRED"), attempts: 1, err: errInvitePaid},
		{name: "webview step is not a completed join", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, joined: &tg.MessagesChatInviteJoinResultWebView{}, attempts: 1, err: errInviteUnavailable},
		{name: "unconfirmed join is not a success", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, attempts: 1, err: errInviteJoin},
		{name: "raw errors cannot expose the invite", checked: &tg.ChatInvite{Title: "Example Group"}, confirmed: &group, joinErr: errors.New("transport: SyntheticInvite"), attempts: 1, err: errInviteJoin},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &inviteFixture{t: t, checked: tc.checked, joined: tc.joined, checkErr: tc.checkErr, joinErr: tc.joinErr}
			result, member, err := checkChatInvite(t.Context(), f, "SyntheticInvite", tc.confirmed, func() bool { return true })
			if !errors.Is(err, tc.err) || f.checks != 1 || f.joins != tc.attempts ||
				member.Key != tc.member || result.Status != tc.status || (result.Preview == nil) != (tc.want == nil) {
				t.Fatalf("result %+v, member %+v, RPCs %d/%d, err %v", result, member, f.checks, f.joins, err)
			}
			if tc.want != nil && *result.Preview != *tc.want {
				t.Fatalf("preview %+v, want %+v", result.Preview, tc.want)
			}
			if err != nil && strings.Contains(err.Error(), "SyntheticInvite") {
				t.Fatal("invite escaped the API")
			}
		})
	}
}

func TestRetiredChatInviteCannotWriteOrReportSuccess(t *testing.T) {
	consent := &ChatInvitePreview{Title: "Example Group", Type: "group"}
	for _, retireAfterJoin := range []bool{false, true} {
		current := true
		f := &inviteFixture{t: t, checked: &tg.ChatInvite{Title: "Example Group"},
			joined: &tg.MessagesChatInviteJoinResultOk{Updates: &tg.UpdatesTooLong{}}}
		wantJoins := 0
		if retireAfterJoin {
			f.onJoin = func() { current = false }
			wantJoins = 1
		} else {
			f.onCheck = func() { current = false }
		}
		result, member, err := checkChatInvite(t.Context(), f, "SyntheticInvite", consent, func() bool { return current })
		if err == nil || member.Key != "" || result.Status != "" || result.Preview != nil || f.joins != wantJoins {
			t.Fatalf("retired invite result %+v, member %+v, joins %d, err %v", result, member, f.joins, err)
		}
	}
}
