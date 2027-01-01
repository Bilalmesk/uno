package tg

import (
	"context"
	"github.com/gotd/td/tg"
	"testing"
	"time"
)

type reminderFixture struct {
	groupCallFixture
	writes int
	ignore bool
}

func (f *reminderFixture) PhoneToggleGroupCallStartSubscription(_ context.Context, r *tg.PhoneToggleGroupCallStartSubscriptionRequest) (tg.UpdatesClass, error) {
	f.writes++
	if !f.ignore && r.Call == f.requests[0].Call {
		f.response.(*tg.GroupCall).ScheduleStartSubscribed = r.Subscribed
	}
	return &tg.Updates{}, nil
}

func TestScheduledReminderUsesOnlyLiveMetadataAndSubscription(t *testing.T) {
	ctx := t.Context()
	ref := &tg.InputGroupCall{ID: 55, AccessHash: 71}
	info := &tg.ChannelFull{ID: 6}
	info.SetCall(ref)
	call := &tg.GroupCall{ID: 55, AccessHash: 71}
	future := int(time.Now().Unix()) + 3600
	call.SetScheduleDate(future)
	f := &reminderFixture{}
	f.response = call
	current := true
	load := func(ctx context.Context, key string) (PeerProfile, error) {
		return PeerProfile{Peer: key, Kind: "channel", Live: true, GroupCall: profileGroupCall(ctx, f, info)}, nil
	}
	rev := profileGroupCall(ctx, f, info).Revision
	set := func(want bool) error {
		return setCallReminder(ctx, f, func() bool { return current }, load, "channel:6", rev, want)
	}
	if rev == "" || set(true) != nil || set(true) != nil || set(false) != nil || f.writes != 2 || call.ScheduleStartSubscribed {
		t.Fatal("subscribe, repeated state or unsubscribe failed")
	}
	f.ignore = true
	if set(true) == nil || f.writes != 3 {
		t.Fatal("unconfirmed write was accepted or retried")
	}
	current = false
	if set(true) == nil {
		t.Fatal("retired session")
	}
	current = true
	call.SetScheduleDate(future + 1)
	if set(true) == nil {
		t.Fatal("rescheduled call")
	}
	call.SetScheduleDate(future)
	call.ID, ref.ID = 56, 56
	if set(true) == nil {
		t.Fatal("replacement at same time")
	}
	call.ID, ref.ID = 55, 55
	call.SetScheduleDate(1)
	if set(true) == nil || profileGroupCall(ctx, f, info).Reminder != nil {
		t.Fatal("past schedule")
	}
	f.response = &tg.GroupCallDiscarded{ID: 55}
	if set(true) == nil || f.writes != 3 {
		t.Fatal("stale state caused a write")
	}
	for _, req := range f.requests {
		if req.Limit != 0 {
			t.Fatal("unexpected participant fetch")
		}
	}
}
