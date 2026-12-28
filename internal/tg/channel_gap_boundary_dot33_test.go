package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/telegram/updates"

	"uno/internal/store"
)

// The ordinary refresh and the real history-page path persist messages.
// This proof drives the exact gap walk with the existing fake page server,
// writing the rows it returns into a real disposable SQLite store.
func recordingGapPages(t *testing.T, m *Manager, server *historyServer) {
	t.Helper()
	m.gapHistoryPageFn = func(ctx context.Context, peer string, before, limit int) (MessagePage, error) {
		page, err := server.page(ctx, peer, before, limit)
		if err != nil {
			return page, err
		}
		for _, row := range page.Messages {
			if err := m.st.UpsertMessage(row); err != nil {
				return MessagePage{}, err
			}
		}
		return page, nil
	}
}

func TestDot33GapAfterOrdinaryRefresh(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 700
	// Ordinary newest page arrives before the channel-specific walk.
	for id := 681; id <= 700; id++ {
		if err := m.st.UpsertMessage(store.Message{PeerKey: "channel:5", MsgID: id}); err != nil {
			t.Fatal(err)
		}
	}
	recordingGapPages(t, m, server)
	job := channelGapJob{gap: updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 140, TopMessage: 700}}
	fetched, reached, next, err := m.recoverChannelGap(context.Background(), job)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("fetched=%d reached=%t next=%d calls=%v", fetched, reached, next, server.calls)
	if reached && fetched < 220 {
		t.Fatalf("false completion: only %d rows fetched toward original cached row 480", fetched)
	}
}

func TestDot33GapResumeDoesNotTreatOwnWritesAsBoundary(t *testing.T) {
	m, server := gapManager(t, 480)
	server.top = 2000
	recordingGapPages(t, m, server)
	job := channelGapJob{gap: updates.ChannelGap{ChannelID: 5, LocalPts: 100, RemotePts: 9999, TopMessage: 2000}}
	fetched, reached, cursor, err := m.recoverChannelGap(context.Background(), job)
	if err != nil || reached || fetched != 1000 || cursor != 1001 {
		t.Fatalf("first pass %d %t %d %v", fetched, reached, cursor, err)
	}
	job.before = cursor
	server.calls = nil
	fetched, reached, next, err := m.recoverChannelGap(context.Background(), job)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("resumed fetched=%d reached=%t next=%d calls=%v", fetched, reached, next, server.calls)
	if reached && fetched < 520 {
		t.Fatalf("false completion on resume: only %d rows fetched toward original cached row 480", fetched)
	}
}
