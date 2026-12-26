package tg

import (
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestSparseUnreadRequiresLiveBoundary(t *testing.T) {
	m, _ := actionFixture(t, true)
	const key = "channel:4"
	if err := m.st.UpsertMessage(store.Message{PeerKey: key, MsgID: 501, TS: 1700000000, Text: "stale"}); err != nil {
		t.Fatal(err)
	}
	post := func(peer int64, id int) tg.MessageClass {
		return &tg.Message{ID: id, Date: 1700000000, PeerID: &tg.PeerChannel{ChannelID: peer}, Message: "fixture"}
	}
	current := func() bool { return true }
	f := &usernameRouteFixture{t: t, historyReply: []tg.MessageClass{post(4, 507), post(4, 503), post(9, 502), post(4, 500)}}
	rows, anchor, err := m.historyWindow(t.Context(), f, key, 501, true, current)
	if err != nil || anchor != 503 || len(rows) != 3 || rows[0].MsgID != 500 || rows[1].MsgID != 503 || rows[2].MsgID != 507 {
		t.Fatalf("anchor %d rows %+v err %v", anchor, rows, err)
	}
	if f.latest != 1 || f.lastHistory.OffsetID != 501 || f.lastHistory.Limit != 41 {
		t.Fatal("the landing must use a single bounded request")
	}
	if exact, err := m.historyAroundPage(t.Context(), f, key, 501, current); err != nil || len(exact) != 0 {
		t.Fatalf("an exact link moved to another post: %+v %v", exact, err)
	}
	f.historyReply = []tg.MessageClass{post(4, 507), post(4, 503), post(9, 500)}
	if got, id, err := m.historyWindow(t.Context(), f, key, 501, true, current); err != nil || id != 0 || len(got) != 0 {
		t.Fatalf("a cached or foreign lower boundary was trusted: %d %+v %v", id, got, err)
	}
}
