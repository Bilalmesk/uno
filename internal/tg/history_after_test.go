package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

type afterHistoryFixture struct {
	req   *tg.MessagesGetHistoryRequest
	calls int
	msgs  []*tg.Message
}

func (f *afterHistoryFixture) MessagesGetHistory(_ context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	f.calls++
	f.req = req
	out := make([]tg.MessageClass, 0, len(f.msgs))
	for _, m := range f.msgs {
		out = append(out, m)
	}
	return &tg.MessagesMessages{Messages: out}, nil
}

// HistoryAfter asks Telegram for the messages immediately newer than afterID
// (OffsetID=afterID, AddOffset=-limit, MinID=afterID), caches them and returns
// them oldest-first from the cache.
func TestHistoryAfterPagesNewerMessagesOldestFirst(t *testing.T) {
	m := dialogPageManager(t)
	key := "user:4"
	if err := m.st.UpsertPeer(store.Peer{Key: key, ID: 4, Kind: store.KindUser}); err != nil {
		t.Fatal(err)
	}
	// Older messages around the boundary and the next page newer than 15.
	for _, id := range []int{14, 15, 16, 17} {
		if err := m.st.UpsertMessage(store.Message{PeerKey: key, MsgID: id, TS: int64(id), Text: "x", SenderKey: key}); err != nil {
			t.Fatal(err)
		}
	}
	peer := &tg.PeerUser{UserID: 4}
	forwarded := &tg.Message{ID: 16, PeerID: peer, Date: 16, Message: "newer, forwarded", Out: false}
	// A forwarded copy on the newer page keeps its origin through the same
	// messageColumns projection every other history read uses.
	forwarded.SetFwdFrom(tg.MessageFwdHeader{FromName: "Uno News", Date: 15})
	rpc := &afterHistoryFixture{msgs: []*tg.Message{
		{ID: 17, PeerID: peer, Date: 17, Message: "newest", Out: false},
		forwarded,
	}}
	rows, err := m.historyAfterPage(t.Context(), rpc, key, 15, 50, func() bool { return true })
	if err != nil {
		t.Fatalf("history after: %v", err)
	}
	if rpc.req == nil || rpc.req.OffsetID != 15 || rpc.req.AddOffset != -50 || rpc.req.Limit != 50 || rpc.req.MinID != 15 {
		t.Fatalf("request shape: %+v", rpc.req)
	}
	if len(rows) != 2 || rows[0].MsgID != 16 || rows[1].MsgID != 17 {
		t.Fatalf("rows not oldest-first after boundary: %+v", rows)
	}
	if rows[0].ForwardName != "Uno News" {
		t.Fatalf("forwarded origin was lost on the newer page: %+v", rows[0])
	}
	// The cache now also holds what Telegram returned even when it was absent.
	if _, err := m.st.GetMessage(key, 16); err != nil || func() bool { _, e := m.st.GetMessage(key, 17); return e != nil }() {
		t.Fatal("fetched newer messages were not cached")
	}
}

// A retired session (account switch or cancel mid-request) is rejected and
// nothing from the page is applied.
func TestHistoryAfterRejectsARetiredSession(t *testing.T) {
	m := dialogPageManager(t)
	key := "user:4"
	if err := m.st.UpsertPeer(store.Peer{Key: key, ID: 4, Kind: store.KindUser}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerUser{UserID: 4}
	rpc := &afterHistoryFixture{msgs: []*tg.Message{
		{ID: 16, PeerID: peer, Date: 16, Message: "drifted", Out: false},
	}}
	if _, err := m.historyAfterPage(t.Context(), rpc, key, 15, 50, func() bool { return false }); err == nil {
		t.Fatal("retired after page was accepted")
	}
	if _, err := m.st.GetMessage(key, 16); err == nil {
		t.Fatal("retired after page was cached")
	}
}
