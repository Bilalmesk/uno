package tg

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

type fakeAdminLog struct {
	req *tg.ChannelsGetAdminLogRequest
	log *tg.ChannelsAdminLogResults
	err error
}

func (f *fakeAdminLog) ChannelsGetAdminLog(_ context.Context, req *tg.ChannelsGetAdminLogRequest) (*tg.ChannelsAdminLogResults, error) {
	f.req = req
	return f.log, f.err
}

func TestAdminLogSummaryAndPaging(t *testing.T) {
	const first = int64(9007199254741999)
	channel := &tg.InputChannel{ChannelID: 72, AccessHash: 987654321}
	f := &fakeAdminLog{log: &tg.ChannelsAdminLogResults{Users: []tg.UserClass{
		&tg.User{ID: 5, FirstName: " Mo\u202e", Phone: "secret", AccessHash: 987654321},
		&tg.User{ID: 6, FirstName: "secret", Deleted: true},
	}}}
	for i := range 50 {
		f.log.Events = append(f.log.Events, tg.ChannelAdminLogEvent{ID: first - int64(i), Date: 10, UserID: 5,
			Action: &tg.ChannelAdminLogEventActionChangeTitle{NewValue: "secret"}})
	}
	f.log.Events[1].UserID = 6
	f.log.Events[1].Action = &tg.ChannelAdminLogEventActionParticipantToggleBan{}
	f.log.Events[2].Action = &tg.ChannelAdminLogEventActionParticipantToggleAdmin{}
	page, err := fetchAdminLog(t.Context(), f, channel, "all", 0)
	if err != nil || f.req.Channel != channel || f.req.Limit != 50 || f.req.MaxID != 0 || page.Before != "9007199254741950" || len(page.Events) != 50 {
		t.Fatal("page or cursor lost")
	}
	if _, set := f.req.GetEventsFilter(); set {
		t.Fatal("all events unexpectedly filtered")
	}
	if page.Events[0].Actor != "Mo" || page.Events[1].Actor != "" || page.Events[1].Kind != "restriction" || page.Events[2].Kind != "admin" {
		t.Fatal("bad actor or action")
	}
	body, err := json.Marshal(page)
	if err != nil || strings.Contains(string(body), "secret") || strings.Contains(string(body), "987654321") {
		t.Fatal("raw data in summary")
	}
	f.log.Events = nil
	for _, filter := range []string{"rights", "members", "messages", "calls"} {
		page, err = fetchAdminLog(t.Context(), f, channel, filter, first)
		flags, set := f.req.GetEventsFilter()
		if err != nil || f.req.MaxID != first || page.Before != "" || page.Events == nil || !set ||
			flags.Promote != (filter == "rights") || flags.Join != (filter == "members") || flags.Delete != (filter == "messages") || flags.GroupCall != (filter == "calls") {
			t.Fatalf("bad filter %s", filter)
		}
	}
}
func TestAdminLogRefusesStaleOrMalformedResults(t *testing.T) {
	channel := &tg.InputChannel{ChannelID: 72}
	f := &fakeAdminLog{log: &tg.ChannelsAdminLogResults{}}
	if _, err := fetchAdminLog(t.Context(), f, channel, "bad", 0); err == nil || f.req != nil {
		t.Fatal("invalid filter reached Telegram")
	}
	e := tg.ChannelAdminLogEvent{ID: 10, Date: 1, Action: &tg.ChannelAdminLogEventActionParticipantJoin{}}
	f.log.Events = []tg.ChannelAdminLogEvent{e, e}
	if _, err := fetchAdminLog(t.Context(), f, channel, "all", 0); err == nil {
		t.Fatal("accepted duplicate events")
	}
	f.log.Events = f.log.Events[:1]
	if _, err := fetchAdminLog(t.Context(), f, channel, "all", 10); err == nil {
		t.Fatal("non-advancing cursor")
	}
	f.err = errors.New("private error")
	if p, err := fetchAdminLog(t.Context(), f, channel, "all", 0); err != ErrAdminLog || len(p.Events) > 0 {
		t.Fatal("leaked refusal")
	}
}

// The three answers have to stay distinct all the way out of the manager: a
// refusal is the only one that is evidence about authority, a request that did
// not complete is the one the interface should retry, and everything else
// proves nothing. A single error for all three is what made the interface read
// a transient as a denial.
func TestAdminLogFailureIsTyped(t *testing.T) {
	channel := &tg.InputChannel{ChannelID: 72, AccessHash: 987654321}
	for _, tc := range []struct {
		name string
		log  *tg.ChannelsAdminLogResults
		err  error
		want error
	}{
		{"a refusal is a denial", nil, tgerr.New(403, "CHAT_ADMIN_REQUIRED"), ErrAdminLogDenied},
		{"a write refusal is a denial", nil, tgerr.New(403, "CHAT_WRITE_FORBIDDEN"), ErrAdminLogDenied},
		{"a channel this account is not in is a denial", nil, tgerr.New(406, "CHANNEL_PRIVATE"), ErrAdminLogDenied},
		{"a malformed channel proves nothing", nil, tgerr.New(400, "CHANNEL_INVALID"), ErrAdminLog},
		{"a bad cursor proves nothing", nil, tgerr.New(400, "MSG_ID_INVALID"), ErrAdminLog},
		{"an unknown typed refusal proves nothing", nil, tgerr.New(403, "SOMETHING_NEW"), ErrAdminLog},
		{"a flood wait is retryable", nil, tgerr.New(420, "FLOOD_WAIT"), ErrAdminLogRetryable},
		{"a transport failure is retryable", nil, &net.OpError{Op: "dial", Err: errors.New("no route")}, ErrAdminLogRetryable},
		{"a server failure is retryable", nil, tgerr.New(500, "INTERNAL"), ErrAdminLogRetryable},
		{"a plain failure proves nothing", nil, errors.New("boom"), ErrAdminLog},
		{"no result proves nothing", nil, nil, ErrAdminLog},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeAdminLog{log: tc.log, err: tc.err}
			if _, err := fetchAdminLog(t.Context(), f, channel, "all", 0); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
	// The positive control: the same call with a page answers with the page, so
	// the cases above are the sorting and not the only output of the function.
	good := &fakeAdminLog{log: &tg.ChannelsAdminLogResults{Events: []tg.ChannelAdminLogEvent{
		{ID: 9, Date: 10, Action: &tg.ChannelAdminLogEventActionChangeTitle{NewValue: "x"}},
	}}}
	if page, err := fetchAdminLog(t.Context(), good, channel, "all", 0); err != nil || len(page.Events) != 1 {
		t.Fatalf("a good page failed: %v", err)
	}
}

// A session that is no longer the one asked about cannot speak for this
// account, whatever its error says: a held old session's transport failure must
// not become a retry the interface acts on, and its refusal is not this
// account's refusal. The current owner's answers stay what they are.
func TestAdminLogStaleIdentityOutranksError(t *testing.T) {
	held := func() bool { return false }
	current := func() bool { return true }
	transport := &net.OpError{Op: "dial", Err: errors.New("no route")}
	for _, tc := range []struct {
		name    string
		err     error
		current func() bool
		want    error
	}{
		{"a held session's transport failure is not a retry", transport, held, ErrAdminLog},
		{"a held session's refusal is not this account's refusal", tgerr.New(403, "CHAT_ADMIN_REQUIRED"), held, ErrAdminLog},
		{"a held session's flood wait is not a retry", tgerr.New(420, "FLOOD_WAIT"), held, ErrAdminLog},
		{"the current owner's transport failure is a retry", transport, current, ErrAdminLogRetryable},
		{"the current owner's refusal is a denial", tgerr.New(403, "CHAT_ADMIN_REQUIRED"), current, ErrAdminLogDenied},
		{"a session that cannot be checked proves nothing", nil, nil, ErrAdminLog},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := adminLogAnswer(tc.err, tc.current); !errors.Is(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
	// The positive control: a current session with no error is not an error, so
	// the rows above are the precedence rather than the only output.
	if got := adminLogAnswer(nil, current); got != nil {
		t.Fatalf("a good answer became %v", got)
	}
}

// The composition Dot named: the fetch classifies its own failure, and the
// manager must not classify it a second time. This is the manager's whole return
// path - `Manager.AdminLog` ends by returning exactly what `adminLogCompose`
// gives back - so a session that is dropped between the compose and the route is
// a failure here rather than only in a wiring nobody tests. A sentinel read as an unknown
// error turned a denial into "proves nothing", so the route answered 502 for a
// 406 refusal.
func TestAdminLogCompositionKeepsItsAnswer(t *testing.T) {
	channel := &tg.InputChannel{ChannelID: 72, AccessHash: 987654321}
	held := func() bool { return false }
	current := func() bool { return true }
	transport := &net.OpError{Op: "dial", Err: errors.New("no route")}
	for _, tc := range []struct {
		name    string
		err     error
		current func() bool
		want    error
	}{
		{"a 406 denial stays a denial through the manager", tgerr.New(406, "CHANNEL_PRIVATE"), current, ErrAdminLogDenied},
		{"a 403 denial stays a denial", tgerr.New(403, "CHAT_ADMIN_REQUIRED"), current, ErrAdminLogDenied},
		{"a flood wait stays retryable", tgerr.New(420, "FLOOD_WAIT"), current, ErrAdminLogRetryable},
		{"a transport failure stays retryable", transport, current, ErrAdminLogRetryable},
		{"an unknown failure stays unverified", errors.New("boom"), current, ErrAdminLog},
		{"a bad cursor stays unverified", tgerr.New(400, "MSG_ID_INVALID"), current, ErrAdminLog},
		{"a held session turns a denial into unverified", tgerr.New(406, "CHANNEL_PRIVATE"), held, ErrAdminLog},
		{"a held session turns a retry into unverified", tgerr.New(420, "FLOOD_WAIT"), held, ErrAdminLog},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeAdminLog{err: tc.err}
			page, err := fetchAdminLog(t.Context(), f, channel, "all", 0)
			_, _, got := adminLogCompose(page, err, tc.current, "channel:72")
			if !errors.Is(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
	// A failure is returned with the session it came from, so the route can ask
	// once more before writing the status; a stale session returns neither.
	f := &fakeAdminLog{err: tgerr.New(420, "FLOOD_WAIT")}
	page, err := fetchAdminLog(t.Context(), f, channel, "all", 0)
	_, session, err := adminLogCompose(page, err, current, "channel:72")
	if !errors.Is(err, ErrAdminLogRetryable) || session == nil || !session() {
		t.Fatalf("a failure lost its session: %v, has session: %v", err, session != nil)
	}
	page, err = fetchAdminLog(t.Context(), f, channel, "all", 0)
	_, session, err = adminLogCompose(page, err, held, "channel:72")
	if !errors.Is(err, ErrAdminLog) || session != nil {
		t.Fatalf("a stale failure kept a session: %v, has session: %v", err, session != nil)
	}

	// The positive control: a good page composes to a page, with the session it
	// came from, so the rows above are the sorting and not the only output.
	f = &fakeAdminLog{log: &tg.ChannelsAdminLogResults{Events: []tg.ChannelAdminLogEvent{
		{ID: 9, Date: 10, Action: &tg.ChannelAdminLogEventActionChangeTitle{NewValue: "x"}},
	}}}
	page, err = fetchAdminLog(t.Context(), f, channel, "all", 0)
	composed, good, err := adminLogCompose(page, err, current, "channel:72")
	if err != nil || len(composed.Events) != 1 || good == nil || !good() || composed.Peer != "channel:72" {
		t.Fatalf("a good page failed to compose: %v, peer %q", err, composed.Peer)
	}
}
