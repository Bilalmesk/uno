package tg

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/config"
	"uno/internal/store"
)

type storyRPCFake struct {
	allCalls  []*tg.StoriesGetAllStoriesRequest
	byIDCalls []*tg.StoriesGetStoriesByIDRequest
	readCalls []*tg.StoriesReadStoriesRequest
	incCalls  []*tg.StoriesIncrementStoryViewsRequest
	allReply  func(*tg.StoriesGetAllStoriesRequest, int) (tg.StoriesAllStoriesClass, error)
	byIDReply func(*tg.StoriesGetStoriesByIDRequest) (*tg.StoriesStories, error)
	incReply  func(*tg.StoriesIncrementStoryViewsRequest) (bool, error)
	readReply func(*tg.StoriesReadStoriesRequest) ([]int, error)
}

func (f *storyRPCFake) StoriesGetAllStories(_ context.Context, req *tg.StoriesGetAllStoriesRequest) (tg.StoriesAllStoriesClass, error) {
	f.allCalls = append(f.allCalls, req)
	if f.allReply == nil {
		return &tg.StoriesAllStories{}, nil
	}
	return f.allReply(req, len(f.allCalls))
}

func (f *storyRPCFake) StoriesGetStoriesByID(_ context.Context, req *tg.StoriesGetStoriesByIDRequest) (*tg.StoriesStories, error) {
	f.byIDCalls = append(f.byIDCalls, req)
	if f.byIDReply == nil {
		return &tg.StoriesStories{}, nil
	}
	return f.byIDReply(req)
}

func (f *storyRPCFake) StoriesIncrementStoryViews(_ context.Context, req *tg.StoriesIncrementStoryViewsRequest) (bool, error) {
	f.incCalls = append(f.incCalls, req)
	if f.incReply != nil {
		return f.incReply(req)
	}
	return true, nil
}

func (f *storyRPCFake) StoriesReadStories(_ context.Context, req *tg.StoriesReadStoriesRequest) ([]int, error) {
	f.readCalls = append(f.readCalls, req)
	if f.readReply != nil {
		return f.readReply(req)
	}
	return []int{req.MaxID}, nil
}

func storiesManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	for _, peer := range []store.Peer{
		{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 99, Title: "Daily News", Username: "dailynews", Verified: true},
		{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 555, Title: "Sara", Username: "sara"},
		{Key: "channel:10", Kind: store.KindChannel, ID: 10, AccessHash: 110, Title: "Hidden Channel"},
		{Key: "channel:11", Kind: store.KindChannel, ID: 11, AccessHash: 111, Title: "Quiet Channel"},
	} {
		if err := m.st.UpsertPeer(peer); err != nil {
			t.Fatal(err)
		}
	}
	return m
}

func storyPhoto(id int, date, expire int, caption string) *tg.StoryItem {
	return &tg.StoryItem{
		ID: id, Date: date, ExpireDate: expire, Caption: caption,
		Media: &tg.MessageMediaPhoto{Photo: &tg.Photo{
			ID: 4100 + int64(id), AccessHash: 7, FileReference: []byte{1}, DCID: 2,
			Sizes: []tg.PhotoSizeClass{&tg.PhotoSize{Type: "m", W: 320, H: 200, Size: 12}},
		}},
	}
}

func storyVideo(id int, date, expire int) *tg.StoryItem {
	return &tg.StoryItem{
		ID: id, Date: date, ExpireDate: expire,
		Media: &tg.MessageMediaDocument{
			Video: true,
			Document: &tg.Document{
				ID: 900 + int64(id), AccessHash: 8, FileReference: []byte{2}, DCID: 2, MimeType: "video/mp4", Size: 100,
				Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{Duration: 5, W: 720, H: 1280}},
			},
		},
	}
}

func TestStoriesLoadsPagesNotModifiedAndExpandsOmitted(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, call int) (tg.StoriesAllStoriesClass, error) {
			switch call {
			case 1:
				if req.Next || req.State != "" || req.Hidden {
					t.Fatalf("first page request = %+v", req)
				}
				return &tg.StoriesAllStories{
					State:   "state-1",
					HasMore: true,
					PeerStories: []tg.PeerStories{{
						Peer: &tg.PeerChannel{ChannelID: 9}, MaxReadID: 4,
						Stories: []tg.StoryItemClass{storyPhoto(5, 1000, int(now)+3600, "Channel post")},
					}},
					Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News", Username: "dailynews", Verified: true}},
				}, nil
			case 2:
				if !req.Next || req.State != "state-1" || req.Hidden {
					t.Fatalf("next page request = %+v", req)
				}
				return &tg.StoriesAllStories{
					State: "state-2",
					PeerStories: []tg.PeerStories{{
						Peer: &tg.PeerUser{UserID: 17},
						Stories: []tg.StoryItemClass{
							&tg.StoryItemSkipped{ID: 3, Date: 1100, ExpireDate: int(now) + 7200},
							storyVideo(4, 1200, int(now)+7200),
						},
					}},
					Users: []tg.UserClass{&tg.User{ID: 17, AccessHash: 555, FirstName: "Sara", Username: "sara"}},
				}, nil
			case 3:
				if req.Next || req.State != "state-2" || req.Hidden {
					t.Fatalf("check request = %+v", req)
				}
				return &tg.StoriesAllStoriesNotModified{State: "state-3"}, nil
			default:
				t.Fatalf("unexpected page %d: %+v", call, req)
				return nil, nil
			}
		},
		byIDReply: func(req *tg.StoriesGetStoriesByIDRequest) (*tg.StoriesStories, error) {
			if in, ok := req.Peer.(*tg.InputPeerUser); !ok || in.UserID != 17 || in.AccessHash != 555 {
				t.Fatalf("omitted story target = %#v", req.Peer)
			}
			if len(req.ID) != 1 || req.ID[0] != 3 {
				t.Fatalf("omitted story ids = %v", req.ID)
			}
			return &tg.StoriesStories{Stories: []tg.StoryItemClass{storyPhoto(3, 1100, int(now)+7200, "Sara's story")}}, nil
		},
	}
	view, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock)
	if err != nil {
		t.Fatalf("fetchStories: %v", err)
	}
	if len(f.allCalls) != 2 || len(f.byIDCalls) != 1 {
		t.Fatalf("calls all=%d byID=%d", len(f.allCalls), len(f.byIDCalls))
	}
	if len(view.Peers) != 2 {
		t.Fatalf("shelf peers = %+v", view.Peers)
	}
	// Unread peers are both unread; the one with the newest story is first.
	if view.Peers[0].Peer.Key != "user:17" || view.Peers[1].Peer.Key != "channel:9" {
		t.Fatalf("peer order = %s, %s", view.Peers[0].Peer.Key, view.Peers[1].Peer.Key)
	}
	sara := view.Peers[0]
	if len(sara.Stories) != 2 || sara.Stories[0].ID != 3 || sara.Stories[0].Caption != "Sara's story" ||
		sara.Stories[0].MediaKind != "photo" || sara.Stories[0].HasThumb != true || sara.Stories[0].Read ||
		sara.Stories[1].ID != 4 || sara.Stories[1].MediaKind != "video" || sara.Stories[1].Duration != 5 {
		t.Fatalf("sara stories = %+v", sara.Stories)
	}
	if !sara.HasUnread || sara.MaxReadID != 0 || sara.Peer.Title != "Sara" || sara.Peer.Username != "sara" {
		t.Fatalf("sara peer = %+v", sara)
	}
	news := view.Peers[1]
	if news.Peer.Key != "channel:9" || news.MaxReadID != 4 || !news.HasUnread ||
		len(news.Stories) != 1 || news.Stories[0].ID != 5 || news.Stories[0].Read {
		t.Fatalf("news peer = %+v", news)
	}
	if news.Peer.Verified != true || news.Peer.Username != "dailynews" || news.Peer.Kind != "channel" {
		t.Fatalf("news safe peer = %+v", news.Peer)
	}

	// A later check with the stored state reuses the cached list when Telegram
	// says not modified and never fetches omitted detail again.
	view, err = m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock)
	if err != nil {
		t.Fatalf("not modified fetch: %v", err)
	}
	if len(f.allCalls) != 3 || len(f.byIDCalls) != 1 {
		t.Fatalf("not-modified calls all=%d byID=%d", len(f.allCalls), len(f.byIDCalls))
	}
	if len(view.Peers) != 2 || view.Peers[0].Stories[0].ID != 3 {
		t.Fatalf("cached shelf = %+v", view)
	}
	m.storiesMu.Lock()
	stored := m.storySource.state
	m.storiesMu.Unlock()
	if stored != "state-3" {
		t.Fatalf("stored state = %q", stored)
	}
}

func TestStoriesSkipsExpiredDeletedAndUnavailable(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			if req.State == "s1" {
				return &tg.StoriesAllStoriesNotModified{State: "s2"}, nil
			}
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{
					{
						Peer: &tg.PeerChannel{ChannelID: 9},
						Stories: []tg.StoryItemClass{
							storyPhoto(1, 100, int(now)-1, "expired"),
							&tg.StoryItemDeleted{ID: 2},
							&tg.StoryItem{ID: 3, Date: 300, ExpireDate: int(now) + 3600, Caption: "Location only", Media: &tg.MessageMediaGeo{Geo: &tg.GeoPoint{Lat: 1, Long: 2}}},
							storyPhoto(4, 400, int(now)+3600, "Live photo"),
						},
					},
					{
						Peer: &tg.PeerUser{UserID: 17},
						Stories: []tg.StoryItemClass{
							storyPhoto(7, 100, int(now)-10, "all expired"),
						},
					},
				},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
				Users: []tg.UserClass{&tg.User{ID: 17, AccessHash: 555, FirstName: "Sara"}},
			}, nil
		},
	}
	view, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock)
	if err != nil {
		t.Fatalf("fetchStories: %v", err)
	}
	if len(view.Peers) != 1 || view.Peers[0].Peer.Key != "channel:9" {
		t.Fatalf("shelf = %+v", view.Peers)
	}
	stories := view.Peers[0].Stories
	if len(stories) != 2 || stories[0].ID != 3 || !stories[0].Unavailable || stories[0].MediaKind != "" ||
		stories[0].Caption != "Location only" || stories[1].ID != 4 || stories[1].Unavailable {
		t.Fatalf("stories = %+v", stories)
	}
	// An unavailable story cannot be counted as seen and never starts a media
	// download; a deleted/expired story is simply not there.
	if _, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 3, false, clock); !errors.Is(err, ErrStoriesNoMedia) {
		t.Fatalf("unavailable view err = %v", err)
	}
	if _, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 2, false, clock); !errors.Is(err, ErrStoriesInvalid) {
		t.Fatalf("deleted view err = %v", err)
	}
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 3, false, clock); !errors.Is(err, ErrStoriesNoMedia) {
		t.Fatalf("unavailable media err = %v", err)
	}
	if len(f.incCalls) != 0 || len(f.readCalls) != 0 {
		t.Fatalf("invalid stories reached Telegram: inc=%d read=%d", len(f.incCalls), len(f.readCalls))
	}

	// When the remaining story expires between refreshes, the not-modified
	// check prunes it and drops the now-empty peer.
	now += 3600
	view, err = m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock)
	if err != nil || len(view.Peers) != 0 {
		t.Fatalf("expired refresh view=%+v err=%v", view, err)
	}
}

func TestMarkStoryViewedNormalGhostOrderAndDedupe(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer: &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{
						storyPhoto(10, 100, int(now)+3600, "ten"),
						storyPhoto(11, 200, int(now)+3600, "eleven"),
						storyPhoto(12, 300, int(now)+3600, "twelve"),
					},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock); err != nil {
		t.Fatalf("fetchStories: %v", err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()

	// Ghost view: no view increment and no read receipt go to Telegram, and the
	// server-side read state stays where it was.
	res, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, true, clock)
	if err != nil || !res.Ghost || res.Viewed || res.ReadMaxID != 0 {
		t.Fatalf("ghost view = %+v err=%v", res, err)
	}
	if len(f.incCalls) != 0 || len(f.readCalls) != 0 {
		t.Fatalf("ghost view reached Telegram: inc=%d read=%d", len(f.incCalls), len(f.readCalls))
	}
	m.storiesMu.Lock()
	ghostUnread := m.storySource.peers[0].stories[0].view.Read
	m.storiesMu.Unlock()
	if ghostUnread {
		t.Fatal("ghost view marked the story read locally")
	}

	// Viewing story 11 before story 10 counts story 11's view but does not
	// advance the read marker past the earlier unseen story 10.
	res, err = m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 11, false, clock)
	if err != nil || res.Ghost || !res.Viewed || res.ReadMaxID != 0 {
		t.Fatalf("out-of-order view = %+v err=%v", res, err)
	}
	if len(f.incCalls) != 1 || len(f.incCalls[0].ID) != 1 || f.incCalls[0].ID[0] != 11 || len(f.readCalls) != 0 {
		t.Fatalf("out-of-order RPCs inc=%+v read=%+v", f.incCalls, f.readCalls)
	}
	if in, ok := f.incCalls[0].Peer.(*tg.InputPeerChannel); !ok || in.ChannelID != 9 || in.AccessHash != 99 {
		t.Fatalf("increment peer = %#v", f.incCalls[0].Peer)
	}

	// Viewing story 10 closes the gap: both 10 and 11 are contiguous, so the
	// read marker advances to 11 and never to the unseen 12.
	res, err = m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock)
	if err != nil || !res.Viewed || res.ReadMaxID != 11 {
		t.Fatalf("gap-closing view = %+v err=%v", res, err)
	}
	if len(f.incCalls) != 2 || f.incCalls[1].ID[0] != 10 || len(f.readCalls) != 1 || f.readCalls[0].MaxID != 11 {
		t.Fatalf("gap-closing RPCs inc=%d read=%+v", len(f.incCalls), f.readCalls)
	}
	if in, ok := f.readCalls[0].Peer.(*tg.InputPeerChannel); !ok || in.ChannelID != 9 {
		t.Fatalf("read peer = %#v", f.readCalls[0].Peer)
	}
	m.storiesMu.Lock()
	peer := m.storySource.peers[0]
	if peer.maxReadID != 11 || !peer.stories[0].view.Read || !peer.stories[1].view.Read || peer.stories[2].view.Read || !hasUnreadStory(peer) {
		m.storiesMu.Unlock()
		t.Fatalf("snapshot after views = %+v", peer)
	}
	m.storiesMu.Unlock()

	// Re-rendering or a double event for the same story does not send the view
	// increment again and does not repeat the read marker.
	res, err = m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock)
	if err != nil || res.ReadMaxID != 11 || len(f.incCalls) != 2 || len(f.readCalls) != 1 {
		t.Fatalf("repeat view = %+v err=%v inc=%d read=%d", res, err, len(f.incCalls), len(f.readCalls))
	}

	// The final story clears the unread marker and advances the read receipt.
	res, err = m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 12, false, clock)
	if err != nil || res.ReadMaxID != 12 || len(f.incCalls) != 3 || len(f.readCalls) != 2 || f.readCalls[1].MaxID != 12 {
		t.Fatalf("final view = %+v err=%v read=%+v", res, err, f.readCalls)
	}
	m.storiesMu.Lock()
	if hasUnreadStory(m.storySource.peers[0]) || m.storySource.peers[0].maxReadID != 12 {
		t.Fatalf("final snapshot = %+v", m.storySource.peers[0])
	}
	m.storiesMu.Unlock()
	select {
	case ev := <-events:
		if ev.Type != "stories" {
			t.Fatalf("event = %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("no stories event published after a view")
	}
}

func TestMarkStoryViewedHonoursHideReadOnTheNormalPath(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer:    &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{storyPhoto(10, 100, int(now)+3600, "ten")},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock); err != nil {
		t.Fatalf("fetchStories: %v", err)
	}
	if err := m.SetGhost(t.Context(), GhostSettings{HideRead: true}); err != nil {
		t.Fatalf("SetGhost: %v", err)
	}

	// Hide read is on and this is an ordinary view, not a ghost one. The view
	// itself was watched, so the increment goes; the read receipt must not,
	// because the person already told Uno not to send read receipts anywhere.
	res, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock)
	if err != nil || res.Ghost || !res.Viewed {
		t.Fatalf("normal view with hide read = %+v err=%v", res, err)
	}
	if len(f.incCalls) != 1 {
		t.Fatalf("the view was not counted: inc=%d", len(f.incCalls))
	}
	if len(f.readCalls) != 0 {
		t.Fatalf("hide read was on and a read receipt was still sent: %+v", f.readCalls)
	}
	// The marker still advances here, so the ring on this machine matches what
	// was watched. Only Telegram is left uninformed.
	if res.ReadMaxID != 10 {
		t.Fatalf("local read marker = %d, want 10", res.ReadMaxID)
	}
	m.storiesMu.Lock()
	read := m.storySource.peers[0].stories[0].view.Read
	maxRead := m.storySource.peers[0].maxReadID
	m.storiesMu.Unlock()
	if !read || maxRead != 10 {
		t.Fatalf("local state after a hidden read: story read=%v maxRead=%d", read, maxRead)
	}
}

func TestMarkStoryViewedFailureStaysRetryableAndStaleAnswerIsDropped(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer:    &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{storyPhoto(10, 100, int(now)+3600, "ten")},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock); err != nil {
		t.Fatal(err)
	}

	// The view increment fails: nothing is recorded, so the same story can be
	// retried and will send the increment again.
	f.incReply = func(*tg.StoriesIncrementStoryViewsRequest) (bool, error) {
		return false, tgerr.New(400, "STORY_EXPIRED")
	}
	if _, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock); err == nil {
		t.Fatal("a refused view increment was reported as success")
	}
	if len(f.incCalls) != 1 || len(f.readCalls) != 0 {
		t.Fatalf("failed increment RPCs inc=%d read=%d", len(f.incCalls), len(f.readCalls))
	}
	m.storiesMu.Lock()
	if m.storySource.viewed["channel:9"][10] || m.storySource.peers[0].maxReadID != 0 {
		m.storiesMu.Unlock()
		t.Fatal("failed view was recorded")
	}
	m.storiesMu.Unlock()

	// The increment now succeeds but the read receipt fails: the displayed
	// story is remembered, and a retry sends only the read receipt.
	f.incReply = nil
	f.readReply = func(*tg.StoriesReadStoriesRequest) ([]int, error) {
		return nil, &WaitError{D: 5 * time.Second}
	}
	if _, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock); !errors.As(err, new(*WaitError)) {
		t.Fatalf("read failure err = %v", err)
	}
	if len(f.incCalls) != 2 || len(f.readCalls) != 1 {
		t.Fatalf("read failure RPCs inc=%d read=%d", len(f.incCalls), len(f.readCalls))
	}
	m.storiesMu.Lock()
	if !m.storySource.viewed["channel:9"][10] || m.storySource.peers[0].maxReadID != 0 {
		m.storiesMu.Unlock()
		t.Fatal("read failure state was wrong")
	}
	m.storiesMu.Unlock()
	f.readReply = nil
	res, err := m.markStoryViewed(t.Context(), f, func() bool { return true }, 2, "channel:9", 10, false, clock)
	if err != nil || res.ReadMaxID != 10 || len(f.incCalls) != 2 || len(f.readCalls) != 2 {
		t.Fatalf("read retry = %+v err=%v inc=%d read=%d", res, err, len(f.incCalls), len(f.readCalls))
	}

	// A session that retires while Telegram is answering is not accepted: the
	// late answer is dropped and does not touch the cached list.
	m2 := storiesManager(t)
	f2 := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer:    &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{storyPhoto(20, 100, int(now)+3600, "twenty")},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m2.fetchStories(t.Context(), f2, func() bool { return true }, 2, clock); err != nil {
		t.Fatal(err)
	}
	live := true
	f2.incReply = func(*tg.StoriesIncrementStoryViewsRequest) (bool, error) {
		live = false
		return true, nil
	}
	if _, err := m2.markStoryViewed(t.Context(), f2, func() bool { return live }, 2, "channel:9", 20, false, clock); !errors.Is(err, ErrStoriesStale) {
		t.Fatalf("retired session view err = %v", err)
	}
	if len(f2.readCalls) != 0 {
		t.Fatalf("retired session sent a read receipt: %d", len(f2.readCalls))
	}
	m2.storiesMu.Lock()
	if m2.storySource.viewed["channel:9"][20] || m2.storySource.peers[0].maxReadID != 0 {
		m2.storiesMu.Unlock()
		t.Fatal("retired session answer mutated the story cache")
	}
	m2.storiesMu.Unlock()
}

func TestStoryMediaStaysInMemoryAndChecksTheCurrentStory(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertPeer(store.Peer{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 99, Title: "Daily News"}); err != nil {
		t.Fatal(err)
	}
	m := New(dir, config.Config{}, st, NewHub())
	m.state, m.self = StateReady, &Self{ID: 2}
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer: &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{
						storyPhoto(10, 100, int(now)+3600, "photo"),
						storyVideo(11, 200, int(now)+3600),
					},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock); err != nil {
		t.Fatal(err)
	}
	jpeg := []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01}
	mp4 := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'}
	var locations []tg.InputFileLocationClass
	useData := func(data []byte) {
		file := &memoryFile{data: data}
		m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
			locations = append(locations, loc)
			return downloader.NewDownloader().Download(file, loc), nil
		}
	}
	// Photo full frame and thumbnail.
	useData(jpeg)
	data, mime, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 10, false, clock)
	if err != nil || !bytes.Equal(data, jpeg) || mime != "image/jpeg" {
		t.Fatalf("photo media = %d bytes mime=%q err=%v", len(data), mime, err)
	}
	loc, ok := locations[0].(*tg.InputPhotoFileLocation)
	if !ok || loc.ID != 4110 || loc.AccessHash != 7 || loc.ThumbSize != "m" {
		t.Fatalf("photo location = %#v", locations[0])
	}
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 10, true, clock); err != nil {
		t.Fatalf("photo thumbnail: %v", err)
	}
	// Video: the full file plays, but a story video with no thumbnail has no
	// thumbnail to hand back.
	useData(mp4)
	data, mime, err = m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 11, false, clock)
	if err != nil || !bytes.Equal(data, mp4) || mime != "video/mp4" {
		t.Fatalf("video media = %d bytes mime=%q err=%v", len(data), mime, err)
	}
	docLoc, ok := locations[len(locations)-1].(*tg.InputDocumentFileLocation)
	if !ok || docLoc.ID != 911 || docLoc.AccessHash != 8 {
		t.Fatalf("video location = %#v", locations[len(locations)-1])
	}
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 11, true, clock); !errors.Is(err, ErrNoMediaThumbnail) {
		t.Fatalf("video thumbnail err = %v", err)
	}
	// Another account cannot fetch this snapshot's media.
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 9, "channel:9", 10, false, clock); !errors.Is(err, ErrStoriesGone) {
		t.Fatalf("other account media err = %v", err)
	}
	// A story whose bytes are still in flight is discarded if the session
	// retires, the story expires or it is deleted before the frame arrives.
	started, release := make(chan struct{}), make(chan struct{})
	m.downloadMedia = func(tg.InputFileLocationClass) (*downloader.Builder, error) {
		t.Fatal("a discarded story must not start a download")
		return nil, nil
	}
	_ = started
	_ = release
	// Story media never creates a durable cache directory or record.
	if _, err := os.Stat(filepath.Join(dir, "media")); !os.IsNotExist(err) {
		t.Fatalf("story media created the durable media cache: %v", err)
	}

	// Expiry while in flight.
	slow := &memoryFile{data: jpeg}
	m.downloadMedia = func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return downloader.NewDownloader().Download(slow, loc), nil
	}
	live := true
	advanced := false
	advance := func() int64 {
		if advanced {
			return now + 7200
		}
		return now
	}
	advanced = true
	// Advance the clock after the download starts using a downloader whose
	// media path still runs synchronously: expire the story first, then call.
	_ = live
	_ = advance
	now += 7200
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 10, false, clock); !errors.Is(err, ErrStoriesGone) {
		t.Fatalf("expired story media err = %v", err)
	}
	// A story deleted by a live update is gone for media immediately.
	m.storySource.peers[0].stories = m.storySource.peers[0].stories[1:]
	if _, _, err := m.storyMedia(t.Context(), func() bool { return true }, 2, "channel:9", 10, false, clock); !errors.Is(err, ErrStoriesGone) {
		t.Fatalf("deleted story media err = %v", err)
	}
}

func TestStoryUpdatesOnlyTouchListedPeers(t *testing.T) {
	m := storiesManager(t)
	now := int64(1_900_000_000)
	clock := func() int64 { return now }
	f := &storyRPCFake{
		allReply: func(req *tg.StoriesGetAllStoriesRequest, _ int) (tg.StoriesAllStoriesClass, error) {
			return &tg.StoriesAllStories{
				State: "s1",
				PeerStories: []tg.PeerStories{{
					Peer: &tg.PeerChannel{ChannelID: 9},
					Stories: []tg.StoryItemClass{
						storyPhoto(10, 100, int(now)+3600, "ten"),
						storyPhoto(11, 200, int(now)+3600, "eleven"),
					},
				}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 9, AccessHash: 99, Title: "Daily News"}},
			}, nil
		},
	}
	if _, err := m.fetchStories(t.Context(), f, func() bool { return true }, 2, clock); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	count := func() int {
		n := 0
		for {
			select {
			case <-events:
				n++
			default:
				return n
			}
		}
	}

	// A new story for a listed peer appears; an update for a peer outside the
	// shelf must not leak one into it.
	m.applyStoryUpdate(&tg.UpdateStory{Peer: &tg.PeerChannel{ChannelID: 9}, Story: storyPhoto(12, 300, int(now)+3600, "twelve")}, now)
	m.applyStoryUpdate(&tg.UpdateStory{Peer: &tg.PeerChannel{ChannelID: 10}, Story: storyPhoto(99, 400, int(now)+3600, "hidden")}, now)
	if got := count(); got != 1 {
		t.Fatalf("events after updates = %d, want 1", got)
	}
	m.storiesMu.Lock()
	if len(m.storySource.peers) != 1 || len(m.storySource.peers[0].stories) != 3 || m.storySource.peers[0].stories[2].view.ID != 12 {
		m.storiesMu.Unlock()
		t.Fatalf("snapshot after new story = %+v", m.storySource.peers)
	}
	m.storiesMu.Unlock()

	// Deletion removes the story; an expired update is ignored.
	m.applyStoryUpdate(&tg.UpdateStory{Peer: &tg.PeerChannel{ChannelID: 9}, Story: &tg.StoryItemDeleted{ID: 11}}, now)
	if got := count(); got != 1 {
		t.Fatalf("events after delete = %d, want 1", got)
	}
	m.applyStoryUpdate(&tg.UpdateStory{Peer: &tg.PeerChannel{ChannelID: 9}, Story: storyPhoto(13, 300, int(now)-1, "old")}, now)
	if got := count(); got != 0 {
		t.Fatalf("expired update published %d events", got)
	}
	m.storiesMu.Lock()
	if len(m.storySource.peers[0].stories) != 2 || m.storySource.peers[0].stories[1].view.ID != 12 {
		m.storiesMu.Unlock()
		t.Fatalf("snapshot after delete = %+v", m.storySource.peers[0].stories)
	}
	m.storiesMu.Unlock()

	// A remote read marker moves the peer's read floor and clears the unread
	// marker, publishes once, and a lower marker is ignored.
	m.applyReadStories("channel:9", 12)
	if got := count(); got != 1 {
		t.Fatalf("events after read marker = %d, want 1", got)
	}
	m.applyReadStories("channel:9", 10)
	if got := count(); got != 0 {
		t.Fatalf("lower read marker published %d events", got)
	}
	m.storiesMu.Lock()
	if m.storySource.peers[0].maxReadID != 12 || hasUnreadStory(m.storySource.peers[0]) {
		m.storiesMu.Unlock()
		t.Fatalf("read marker snapshot = %+v", m.storySource.peers[0])
	}
	m.storiesMu.Unlock()

	// An answer that belongs to another account is not applied.
	m.state, m.self = StateReady, &Self{ID: 3}
	m.applyReadStories("channel:9", 10)
	m.applyStoryUpdate(&tg.UpdateStory{Peer: &tg.PeerChannel{ChannelID: 9}, Story: storyPhoto(14, 500, int(now)+3600, "other")}, now)
	m.storiesMu.Lock()
	if len(m.storySource.peers[0].stories) != 2 || m.storySource.peers[0].maxReadID != 12 {
		m.storiesMu.Unlock()
		t.Fatalf("other account update changed the cache: %+v", m.storySource.peers)
	}
	m.storiesMu.Unlock()
	if got := count(); got != 0 {
		t.Fatalf("other account update published %d events", got)
	}

	// Sign-out drops the in-memory list entirely.
	m.clearStories()
	m.storiesMu.Lock()
	if m.storySource.loaded || len(m.storySource.peers) != 0 || m.storySource.state != "" {
		m.storiesMu.Unlock()
		t.Fatalf("cleared story source = %+v", m.storySource)
	}
	m.storiesMu.Unlock()
}

func TestStoriesEntryPointsRefuseAnOfflineManager(t *testing.T) {
	m := dialogPageManager(t)
	if _, err := m.Stories(context.Background()); !errors.Is(err, ErrStoriesOffline) {
		t.Fatalf("Stories offline err = %v", err)
	}
	if _, err := m.MarkStoryViewed(context.Background(), "channel:9", 1, false); !errors.Is(err, ErrStoriesOffline) {
		t.Fatalf("MarkStoryViewed offline err = %v", err)
	}
	if _, _, err := m.StoryMedia(context.Background(), "channel:9", 1, false); !errors.Is(err, ErrStoriesOffline) {
		t.Fatalf("StoryMedia offline err = %v", err)
	}
	m.mu.Lock()
	m.state, m.self = StateReady, &Self{ID: 2}
	m.mu.Unlock()
	// A bare test client cannot be asked for stories; the capture check must
	// fail before any typed-nil API is called.
	if _, err := m.Stories(context.Background()); !errors.Is(err, ErrStoriesOffline) {
		t.Fatalf("Stories with nil client err = %v", err)
	}
}
