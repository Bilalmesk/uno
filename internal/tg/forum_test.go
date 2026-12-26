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

// The list is the forum's topics in the order Telegram sends them, with the
// fields the topic list draws.
func TestTopicsReadsAForumsTopics(t *testing.T) {
	m := forumManager(t)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count: 2,
		Topics: []wire.ForumTopicClass{
			topicRow(11, 20, "Announcements", 3),
			topicRow(12, 20, "Off topic", 0),
		},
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
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count: 2,
		Topics: []wire.ForumTopicClass{
			topicRow(11, 20, "Announcements", 1),
			topicRow(11, 20, "Announcements again", 1),
			topicRow(13, 77, "Another chat's topic", 0),
		},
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
	first := make([]wire.ForumTopicClass, 0, topicPageLimit)
	for i := 0; i < topicPageLimit; i++ {
		first = append(first, topicRow(5000-i, 20, "topic", 0))
	}
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{
		{Count: topicPageLimit + 1, Topics: first},
		{Count: topicPageLimit + 1, Topics: []wire.ForumTopicClass{topicRow(400, 20, "the last one", 0)}},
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
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{Count: 1, Topics: []wire.ForumTopicClass{topicRow(11, 20, "a", 0)}}}}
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
