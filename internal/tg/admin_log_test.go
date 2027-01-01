package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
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
