package tg

import (
	"context"
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

type fakeTopicRPC struct {
	pages []*wire.MessagesForumTopics
	err   error
	calls []*wire.MessagesGetForumTopicsRequest
}

func (f *fakeTopicRPC) MessagesGetForumTopics(_ context.Context, req *wire.MessagesGetForumTopicsRequest) (*wire.MessagesForumTopics, error) {
	f.calls = append(f.calls, req)
	if f.err != nil {
		return nil, f.err
	}
	if len(f.calls) > len(f.pages) {
		return &wire.MessagesForumTopics{}, nil
	}
	return f.pages[len(f.calls)-1], nil
}

func forumManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:20", Kind: store.KindChannel, ID: 20, AccessHash: 120, Group: true, Forum: true}); err != nil {
		t.Fatal(err)
	}
	return m
}

func topicRow(id int, channel int64, title string, unread int) *wire.ForumTopic {
	return &wire.ForumTopic{ID: id, Date: 1000 + id, Peer: &wire.PeerChannel{ChannelID: channel}, Title: title, UnreadCount: unread, TopMessage: id * 10}
}

// topicMessage is the message a topic ends on, which is what the answer carries
// and what the cursor's date comes from.
func topicMessage(id int, channel int64, date int) *wire.Message {
	return &wire.Message{ID: id, Date: date, PeerID: &wire.PeerChannel{ChannelID: channel}}
}

// witness is the answer's own proof of where a topic row ends: the message it
// points at, for the same chat.
func witness(rows ...*wire.ForumTopic) []wire.MessageClass {
	out := make([]wire.MessageClass, 0, len(rows))
	for _, row := range rows {
		out = append(out, topicMessage(row.TopMessage, 20, 2000+row.TopMessage))
	}
	return out
}

// The list is the forum's topics in the order Telegram sends them, with the
// fields the topic list draws.
func TestTopicsReadsAForumsTopics(t *testing.T) {
	m := forumManager(t)
	rows := []*wire.ForumTopic{
		topicRow(11, 20, "Announcements", 3),
		topicRow(12, 20, "Off topic", 0),
	}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count:    2,
		Topics:   []wire.ForumTopicClass{rows[0], rows[1]},
		Messages: witness(rows...),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 2 || !list.Complete || list.Total != 2 {
		t.Fatalf("list = %+v, want two complete topics", list)
	}
	first := list.Topics[0]
	if first.ID != 11 || first.Title != "Announcements" || first.Unread != 3 || first.TopMessage != 110 {
		t.Fatalf("first topic = %+v, want the row Telegram sent", first)
	}
	if len(api.calls) != 1 || api.calls[0].Limit != topicPageLimit {
		t.Fatalf("calls = %d, want one at the page limit", len(api.calls))
	}
}

// A topic row that belongs to another chat, or one already seen, is not a topic
// of this forum.
func TestTopicsAdmitsOnlyThisForumsRows(t *testing.T) {
	m := forumManager(t)
	rows := []*wire.ForumTopic{
		topicRow(11, 20, "Announcements", 1),
		topicRow(11, 20, "Announcements again", 1),
		topicRow(13, 77, "Another chat's topic", 0),
	}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count:    2,
		Topics:   []wire.ForumTopicClass{rows[0], rows[1], rows[2]},
		Messages: witness(rows[0]),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 1 || list.Topics[0].ID != 11 {
		t.Fatalf("topics = %+v, want only this forum's row once", list.Topics)
	}
}

// More topics than one page: the walk continues from the last row of the page.
func TestTopicsWalksPastTheFirstPage(t *testing.T) {
	m := forumManager(t)
	first := make([]*wire.ForumTopic, 0, topicPageLimit)
	for i := 0; i < topicPageLimit; i++ {
		first = append(first, topicRow(5000-i, 20, "topic", 0))
	}
	last := topicRow(400, 20, "the last one", 0)
	classes := make([]wire.ForumTopicClass, 0, topicPageLimit)
	for _, row := range first {
		classes = append(classes, row)
	}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: topicPageLimit + 1, Topics: classes, Messages: witness(first...)},
		{Count: topicPageLimit + 1, Topics: []wire.ForumTopicClass{last}, Messages: witness(last)},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != topicPageLimit+1 || !list.Complete {
		t.Fatalf("topics = %d complete = %v, want %d and complete", len(list.Topics), list.Complete, topicPageLimit+1)
	}
	if len(api.calls) != 2 || api.calls[1].OffsetTopic != 5000-topicPageLimit+1 {
		t.Fatalf("second page asked from topic %d, want the last row of the first page", api.calls[1].OffsetTopic)
	}
}

// Telegram says a page may come back shorter than asked for while more topics
// remain, so a short page is not the end of the list: the count decides.
func TestTopicsContinuesPastAShortPage(t *testing.T) {
	m := forumManager(t)
	rows := []*wire.ForumTopic{
		topicRow(31, 20, "one", 0),
		topicRow(32, 20, "two", 0),
		topicRow(33, 20, "three", 0),
	}
	more := []*wire.ForumTopic{
		topicRow(34, 20, "four", 0),
		topicRow(35, 20, "five", 0),
	}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 5, Topics: []wire.ForumTopicClass{rows[0], rows[1], rows[2]}, Messages: witness(rows...)},
		{Count: 5, Topics: []wire.ForumTopicClass{more[0], more[1]}, Messages: witness(more...)},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want the short page continued", len(api.calls))
	}
	if len(list.Topics) != 5 || !list.Complete || list.Total != 5 {
		t.Fatalf("list = %d topics complete=%v total=%d, want five and complete", len(list.Topics), list.Complete, list.Total)
	}
	if api.calls[1].OffsetTopic != 33 || api.calls[1].OffsetID != 330 {
		t.Fatalf("second page asked from topic %d message %d, want the last row of the short page", api.calls[1].OffsetTopic, api.calls[1].OffsetID)
	}
}

// The cursor is Telegram's three-part one, and by activity order its date is
// the date of the topic's last message - not the topic row's own date. A topic
// created earlier but active later is the case that separates the two.
func TestTopicsTakesTheCursorFromTheTopicsLastMessage(t *testing.T) {
	m := forumManager(t)
	// Created long ago, last active now: creation date 100, last message 200.
	row := &wire.ForumTopic{ID: 17, Date: 100, Peer: &wire.PeerChannel{ChannelID: 20}, Title: "old topic, new life", TopMessage: 901}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 3, Topics: []wire.ForumTopicClass{row}, Messages: []wire.MessageClass{topicMessage(901, 20, 200)}},
		{Count: 3, Topics: []wire.ForumTopicClass{}, Messages: nil},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want the walk to continue from the cursor", len(api.calls))
	}
	next := api.calls[1]
	if next.OffsetDate != 200 || next.OffsetID != 901 || next.OffsetTopic != 17 {
		t.Fatalf("cursor = date %d id %d topic %d, want 200/901/17", next.OffsetDate, next.OffsetID, next.OffsetTopic)
	}
	if list.Complete {
		t.Fatalf("list = %+v, want incomplete: the forum said three and one was read", list)
	}
}

// The same forum asked for in creation order paginates on the topic's own date.
func TestTopicsTakesTheCursorFromTheRowInCreationOrder(t *testing.T) {
	m := forumManager(t)
	row := &wire.ForumTopic{ID: 17, Date: 100, Peer: &wire.PeerChannel{ChannelID: 20}, Title: "old topic, new life", TopMessage: 901}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 3, OrderByCreateDate: true, Topics: []wire.ForumTopicClass{row}},
		{Count: 3, OrderByCreateDate: true},
	}}
	if _, err := m.topics(context.Background(), api, live(), "channel:20"); err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want the walk to continue from the cursor", len(api.calls))
	}
	next := api.calls[1]
	if next.OffsetDate != 100 || next.OffsetID != 901 || next.OffsetTopic != 17 {
		t.Fatalf("cursor = date %d id %d topic %d, want 100/901/17", next.OffsetDate, next.OffsetID, next.OffsetTopic)
	}
}

// Without the message the answer does not prove where the page ends, so there
// is no cursor: the walk stops and says the list is incomplete rather than
// asking again from a date nobody witnessed.
func TestTopicsStopsWhenTheAnswerDoesNotCarryTheLastMessage(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "a", 0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 4, Topics: []wire.ForumTopicClass{row}},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 1 {
		t.Fatalf("calls = %d, want no second ask without a witness", len(api.calls))
	}
	if len(list.Topics) != 1 || list.Complete {
		t.Fatalf("list = %+v, want the row read and the list incomplete", list)
	}
}

// A message of another chat that happens to share the id is not a witness.
func TestTopicsRefusesAForeignWitness(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "a", 0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 4, Topics: []wire.ForumTopicClass{row}, Messages: []wire.MessageClass{topicMessage(row.TopMessage, 77, 2000)}},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 1 {
		t.Fatalf("calls = %d, want no second ask from a foreign message", len(api.calls))
	}
	if list.Complete {
		t.Fatalf("list = %+v, want incomplete", list)
	}
}

// A deleted topic is not a topic row: it is not drawn, and it does not become
// the cursor when it is the last thing on the page.
func TestTopicsSkipsDeletedTopics(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "a", 0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 3, Topics: []wire.ForumTopicClass{
			row,
			&wire.ForumTopicDeleted{ID: 99},
		}, Messages: witness(row)},
		{Count: 3},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 1 || list.Topics[0].ID != 11 {
		t.Fatalf("topics = %+v, want the live row only", list.Topics)
	}
	if len(api.calls) != 2 || api.calls[1].OffsetTopic != 11 {
		t.Fatalf("second page asked from topic %d, want the last live row", api.calls[1].OffsetTopic)
	}
}

// A page that does not move the cursor ends the walk instead of asking the same
// question again.
func TestTopicsStopsWhenTheCursorDoesNotMove(t *testing.T) {
	m := forumManager(t)
	rows := []*wire.ForumTopic{
		topicRow(41, 20, "one", 0),
		topicRow(42, 20, "two", 0),
	}
	classes := []wire.ForumTopicClass{rows[0], rows[1]}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: 9, Topics: classes, Messages: witness(rows...)},
		{Count: 9, Topics: classes, Messages: witness(rows...)},
	}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want the walk to stop when the page repeats", len(api.calls))
	}
	if len(list.Topics) != 2 || list.Complete {
		t.Fatalf("list = %+v, want two rows once and incomplete", list)
	}
}

// A chat that is not a forum says so, rather than answering with no topics.
func TestTopicsTellsNotAForumFromNoTopics(t *testing.T) {
	m := forumManager(t)
	notForum := &fakeTopicRPC{err: tgerr.New(400, "CHANNEL_FORUM_MISSING")}
	if _, err := m.topics(context.Background(), notForum, live(), "channel:20"); !errors.Is(err, ErrTopicsNotForum) {
		t.Fatalf("err = %v, want the not-a-forum answer", err)
	}

	empty := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{Count: 0}}}
	list, err := m.topics(context.Background(), empty, live(), "channel:20")
	if err != nil || len(list.Topics) != 0 || !list.Complete {
		t.Fatalf("empty forum = %+v, %v; want an empty complete list", list, err)
	}
}

// A session that is gone never asks, and a reply from a retired session is not
// used.
func TestTopicsNeedsTheSessionItStartedWith(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "a", 0)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{Count: 1, Topics: []wire.ForumTopicClass{row}, Messages: witness(row)}}}
	if _, err := m.topics(context.Background(), api, func() bool { return false }, "channel:20"); !errors.Is(err, ErrTopicsOffline) {
		t.Fatalf("err = %v, want the offline answer", err)
	}
	if len(api.calls) != 0 {
		t.Fatalf("asked Telegram without a session: %d calls", len(api.calls))
	}

	calls := 0
	retiring := func() bool { calls++; return calls < 3 }
	if _, err := m.topics(context.Background(), api, retiring, "channel:20"); !errors.Is(err, ErrTopicsOffline) {
		t.Fatalf("err = %v, want the offline answer for a retired session", err)
	}
}

// A short page can be coherent even when the server has a nonzero event
// count. Changes to that count, total, or ordering invalidate the walk.
func TestTopicsCoherentTraversal(t *testing.T) {
	for _, tc := range []struct {
		name     string
		count    int
		pts      int
		creation bool
		deleted  bool
		complete bool
	}{
		{"stable", 3, 100, false, false, true},
		{"same-count replacement", 3, 102, false, false, false},
		{"count shrank", 2, 100, false, false, false},
		{"count grew", 4, 100, false, false, false},
		{"zero count", 0, 100, false, false, false},
		{"order changed", 3, 100, true, false, false},
		{"deleted previously seen", 3, 102, false, true, false},
		{"deletion despite stable metadata", 3, 100, false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := forumManager(t)
			old, anchor, tail := topicRow(30, 20, "old", 0), topicRow(20, 20, "anchor", 0), topicRow(10, 20, "tail", 0)
			// For the replacement case, a new topic 40 was inserted ahead
			// of the cursor when 30 was deleted; the tail is still 10.
			next := []wire.ForumTopicClass{tail}
			if tc.deleted {
				next = append([]wire.ForumTopicClass{&wire.ForumTopicDeleted{ID: 30}}, next...)
			}
			api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
				{Count: 3, Pts: 100, Topics: []wire.ForumTopicClass{old, anchor}, Messages: witness(old, anchor)},
				{Count: tc.count, Pts: tc.pts, OrderByCreateDate: tc.creation, Topics: next, Messages: witness(tail)},
			}}
			list, err := m.topics(context.Background(), api, live(), "channel:20")
			if err != nil {
				t.Fatal(err)
			}
			if len(api.calls) != 2 || api.calls[1].OffsetTopic != 20 {
				t.Fatalf("wrong request budget/cursor: %+v", api.calls)
			}
			if list.Complete != tc.complete || list.Total != tc.count {
				t.Fatalf("incoherent completion/count: %+v", list)
			}
			want := 2
			if tc.complete {
				want = 3
			} else if tc.deleted {
				want = 1
			}
			if len(list.Topics) != want {
				t.Fatalf("unexpected partial rows: %+v", list)
			}
			if tc.deleted && list.Topics[0].ID != 20 {
				t.Fatalf("confirmed deleted topic retained: %+v", list)
			}
			if tc.complete && list.Topics[2].ID != 10 {
				t.Fatalf("stable tail omitted: %+v", list)
			}
		})
	}
}

func TestTopicsRejectsOvershootAndContradictoryDeletion(t *testing.T) {
	for _, tc := range []struct {
		name  string
		count int
		rows  []wire.ForumTopicClass
		want  int
	}{
		{"overshoot", 1, []wire.ForumTopicClass{topicRow(30, 20, "a", 0), topicRow(20, 20, "b", 0)}, 2},
		{"zero with rows", 0, []wire.ForumTopicClass{topicRow(30, 20, "a", 0)}, 1},
		{"tombstone before live", 1, []wire.ForumTopicClass{&wire.ForumTopicDeleted{ID: 30}, topicRow(30, 20, "a", 0), topicRow(20, 20, "b", 0)}, 1},
		{"tombstone after live", 1, []wire.ForumTopicClass{topicRow(30, 20, "a", 0), topicRow(20, 20, "b", 0), &wire.ForumTopicDeleted{ID: 30}}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := forumManager(t)
			api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{Count: tc.count, Pts: 100, Topics: tc.rows}}}
			list, err := m.topics(context.Background(), api, live(), "channel:20")
			if err != nil || list.Complete || len(list.Topics) != tc.want {
				t.Fatalf("list=%+v err=%v", list, err)
			}
			if len(api.calls) != 1 {
				t.Fatalf("unexpected extra request: %d", len(api.calls))
			}
			if tc.want == 1 && tc.count == 1 && list.Topics[0].ID != 20 {
				t.Fatalf("tombstone resurrected: %+v", list)
			}
		})
	}
}

func TestTopicsCoherentWalkRemainsBounded(t *testing.T) {
	m := forumManager(t)
	api := &fakeTopicRPC{}
	for i := 0; i < topicPageGuard+1; i++ {
		row := topicRow(100-i, 20, "topic", 0)
		api.pages = append(api.pages, &wire.MessagesForumTopics{Count: 100, Pts: 100, Topics: []wire.ForumTopicClass{row}, Messages: witness(row)})
	}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil || list.Complete || len(list.Topics) != topicPageGuard || len(api.calls) != topicPageGuard {
		t.Fatalf("unbounded or falsely complete: %+v calls=%d err=%v", list, len(api.calls), err)
	}
}

// The read floor a topic is drawn against is Telegram's own statement on the
// topic object. Without it the page falls back to the forum's marker, which is
// a different chat's read position and puts the line on a message this topic
// never called unread.
func TestTopicsCarryTheTopicsOwnReadFloor(t *testing.T) {
	m := forumManager(t)
	rows := []*wire.ForumTopic{
		topicRow(11, 20, "Announcements", 3),
		topicRow(12, 20, "Off topic", 0),
	}
	rows[0].ReadInboxMaxID = 105
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count:    2,
		Topics:   []wire.ForumTopicClass{rows[0], rows[1]},
		Messages: witness(rows...),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 2 {
		t.Fatalf("list = %+v, want two topics", list)
	}
	if list.Topics[0].ReadInbox == nil || *list.Topics[0].ReadInbox != 105 {
		t.Fatalf("read floor = %v, want the 105 Telegram stated", list.Topics[0].ReadInbox)
	}
	// A full row always states a floor, and zero is a statement: this topic has
	// been read to nothing. The page draws its line above the first message
	// rather than treating zero as silence.
	if list.Topics[1].ReadInbox == nil || *list.Topics[1].ReadInbox != 0 {
		t.Fatalf("read floor = %v, want a stated 0", list.Topics[1].ReadInbox)
	}
}

// Zero is a floor, not a silence. A topic nobody has read is read to 0, and the
// page draws its line above the first message; a page that treated 0 as
// "unknown" would show no line at all in exactly the case a reader most needs
// one.
func TestAZeroReadFloorIsStatedRatherThanDropped(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "Announcements", 3)
	row.ReadInboxMaxID = 0
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count:    1,
		Topics:   []wire.ForumTopicClass{row},
		Messages: witness(row),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 1 || list.Topics[0].ReadInbox == nil {
		t.Fatalf("list = %+v, want a stated zero floor", list.Topics)
	}
	if got := *list.Topics[0].ReadInbox; got != 0 {
		t.Fatalf("read floor = %d, want 0", got)
	}
	// A negative value is not a position in a chat and is not published as one.
	if floor := topicFloor(-1); floor != nil {
		t.Fatalf("negative floor = %d, want nil", *floor)
	}
}

// A reduced topic row states only its identity, title and icon. Its top message,
// read floor and counts are not information Telegram gave, so it is not admitted
// as a topic of the list rather than admitted with zeroes that would read as a
// topic nobody has read and advance the cursor.
func TestAShortTopicRowIsNotAdmitted(t *testing.T) {
	m := forumManager(t)
	short := topicRow(11, 20, "Announcements", 0)
	short.Short = true
	full := topicRow(12, 20, "Off topic", 2)
	full.ReadInboxMaxID = 100
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count:    2,
		Topics:   []wire.ForumTopicClass{short, full},
		Messages: witness(short, full),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Topics) != 1 || list.Topics[0].ID != 12 {
		t.Fatalf("list = %+v, want only the full row", list.Topics)
	}
}
