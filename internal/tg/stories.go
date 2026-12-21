package tg

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Telegram Stories, step one: the active-story shelf and its viewer.
//
// The list state is Telegram's opaque pagination token, remembered for the
// signed-in account only. Story media is fetched through this manager, checked
// against the current account, peer, story and expiry on every call, and kept
// in memory only: a story expires, and its bytes must not leak into Vault, the
// durable media cache or an export path.
var (
	ErrStoriesOffline     = errors.New("Connect to Telegram before opening stories.")
	ErrStoriesUnavailable = errors.New("Stories are unavailable right now.")
	ErrStoriesInvalid     = errors.New("That story is not available.")
	ErrStoriesGone        = errors.New("This story has expired.")
	ErrStoriesStale       = errors.New("This story list changed. Try again.")
	ErrStoriesUnconfirmed = errors.New("Telegram did not confirm the story view.")
	ErrStoriesNoMedia     = errors.New("This story has no media to show.")
)

// StoryPeerInfo is the small, safe subset of a peer the shelf and viewer draw.
// It never carries an access hash or a file reference.
type StoryPeerInfo struct {
	Key      string `json:"key"`
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Username string `json:"username,omitempty"`
	Verified bool   `json:"verified,omitempty"`
	Group    bool   `json:"group,omitempty"`
}

// StoryItemView is one active story as the page sees it. Media bytes and file
// references stay in the core.
type StoryItemView struct {
	ID          int    `json:"id"`
	Date        int    `json:"date"`
	ExpireAt    int    `json:"expire_at"`
	Caption     string `json:"caption,omitempty"`
	MediaKind   string `json:"media_kind,omitempty"`
	Width       int    `json:"width,omitempty"`
	Height      int    `json:"height,omitempty"`
	Duration    int    `json:"duration,omitempty"`
	HasThumb    bool   `json:"has_thumb,omitempty"`
	Unavailable bool   `json:"unavailable,omitempty"`
	Read        bool   `json:"read"`
	Views       int    `json:"views,omitempty"`
}

// StoryPeerView is one peer in the active-story shelf.
type StoryPeerView struct {
	Peer      StoryPeerInfo   `json:"peer"`
	Stories   []StoryItemView `json:"stories"`
	MaxReadID int             `json:"max_read_id"`
	HasUnread bool            `json:"has_unread"`
}

// StoriesView is the active-story shelf. Hidden stories are never mixed in.
type StoriesView struct {
	Peers []StoryPeerView `json:"peers"`
}

// StoryViewResult is what the core confirmed after a story was displayed.
type StoryViewResult struct {
	Peer      string `json:"peer"`
	StoryID   int    `json:"story_id"`
	Ghost     bool   `json:"ghost"`
	Viewed    bool   `json:"viewed"`
	ReadMaxID int    `json:"read_max_id"`
}

type storiesRPC interface {
	StoriesGetAllStories(context.Context, *tg.StoriesGetAllStoriesRequest) (tg.StoriesAllStoriesClass, error)
	StoriesGetStoriesByID(context.Context, *tg.StoriesGetStoriesByIDRequest) (*tg.StoriesStories, error)
	StoriesReadStories(context.Context, *tg.StoriesReadStoriesRequest) ([]int, error)
	StoriesIncrementStoryViews(context.Context, *tg.StoriesIncrementStoryViewsRequest) (bool, error)
}

type cachedStory struct {
	view  StoryItemView
	media MediaInfo
	// usable means the story has drawable photo or video media whose fetch
	// descriptor is in media. Unavailable stories stay on the shelf so their
	// caption can still be read, but they never mark seen or fetch media.
	usable bool
}

type cachedStoryPeer struct {
	peer      StoryPeerInfo
	stories   []cachedStory
	maxReadID int
}

// storiesSource is the in-memory active list and opaque Telegram state for one
// account. Media descriptors live here only and disappear with the snapshot.
type storiesSource struct {
	account int64
	state   string
	loaded  bool
	peers   []cachedStoryPeer
	// viewed records stories this running core has displayed and counted, so
	// repeated events do not send the same view twice. A failed read receipt
	// leaves viewed set and retries only the read call.
	viewed map[string]map[int]bool
}

const (
	storyMaxPages      = 25
	storyMaxMediaBytes = 48 << 20
)

// errStoryTooLarge stops a download at the cap instead of after it.
var errStoryTooLarge = errors.New("story media is larger than the cap")

// cappedBuffer collects bytes and refuses the write that would pass the cap, so
// the stream ends there rather than being read to the end and then discarded.
type cappedBuffer struct {
	buf bytes.Buffer
	max int
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.buf.Len()+len(p) > c.max {
		return 0, errStoryTooLarge
	}
	return c.buf.Write(p)
}

// clearStories drops the active story list and every in-memory media
// descriptor. Signing out calls this so the next account starts clean.
func (m *Manager) clearStories() {
	m.storiesMu.Lock()
	defer m.storiesMu.Unlock()
	m.storySource = storiesSource{}
}

// storySession captures the connected session and returns a check that it is
// still the same client, account and ready state. Every story RPC is bound to
// it, so an answer from a retired account is discarded.
func (m *Manager) storySession(ctx context.Context) (*telegram.Client, func() bool, int64) {
	client, current := m.linkReadSession(ctx)
	if client == nil || !current() {
		return nil, func() bool { return false }, 0
	}
	m.mu.Lock()
	self := m.self
	m.mu.Unlock()
	if self == nil || self.ID <= 0 {
		return nil, func() bool { return false }, 0
	}
	return client, current, self.ID
}

// Stories loads the active stories for the signed-in account, using the stored
// opaque list state to ask Telegram only for what changed. It never asks for
// the hidden story list and never mixes hidden stories into the result.
func (m *Manager) Stories(ctx context.Context) (StoriesView, error) {
	client, current, account := m.storySession(ctx)
	if client == nil || !current() {
		return StoriesView{}, ErrStoriesOffline
	}
	return m.fetchStories(ctx, client.API(), current, account, func() int64 { return time.Now().Unix() })
}

func (m *Manager) fetchStories(ctx context.Context, api storiesRPC, current func() bool, account int64, now func() int64) (StoriesView, error) {
	m.storiesFetchMu.Lock()
	defer m.storiesFetchMu.Unlock()
	if !current() || ctx.Err() != nil {
		return StoriesView{}, ErrStoriesStale
	}

	m.storiesMu.Lock()
	if m.storySource.loaded && m.storySource.account != account {
		m.storySource = storiesSource{}
	}
	state := m.storySource.state
	loaded := m.storySource.loaded && m.storySource.account == account
	m.storiesMu.Unlock()

	req := &tg.StoriesGetAllStoriesRequest{}
	if loaded && state != "" {
		req.State = state
	}
	var (
		allPeers  []tg.PeerStories
		users     []tg.UserClass
		chats     []tg.ChatClass
		nextState string
		complete  bool
	)
	for page := 0; page < storyMaxPages; page++ {
		if !current() || ctx.Err() != nil {
			return StoriesView{}, ErrStoriesStale
		}
		res, err := api.StoriesGetAllStories(ctx, req)
		if err != nil {
			return StoriesView{}, humanError(err)
		}
		if !current() || ctx.Err() != nil {
			return StoriesView{}, ErrStoriesStale
		}
		switch v := res.(type) {
		case *tg.StoriesAllStoriesNotModified:
			if v == nil {
				return StoriesView{}, ErrStoriesUnconfirmed
			}
			if v.State != "" {
				nextState = v.State
			} else {
				nextState = state
			}
			if !loaded {
				return StoriesView{}, ErrStoriesUnavailable
			}
			// Not modified: keep the cached list, pruning stories that expired
			// since, and refresh the opaque state.
			m.storiesMu.Lock()
			if m.storySource.account != account || !m.storySource.loaded {
				m.storiesMu.Unlock()
				return StoriesView{}, ErrStoriesStale
			}
			if nextState != "" {
				m.storySource.state = nextState
			}
			view := buildStoriesView(m.storySource, now())
			m.storiesMu.Unlock()
			return view, nil
		case *tg.StoriesAllStories:
			if v == nil {
				return StoriesView{}, ErrStoriesUnconfirmed
			}
			allPeers = append(allPeers, v.PeerStories...)
			users = append(users, v.Users...)
			chats = append(chats, v.Chats...)
			if v.State != "" {
				nextState = v.State
			}
			if !v.HasMore {
				complete = true
				break
			}
			if nextState == "" {
				return StoriesView{}, ErrStoriesUnconfirmed
			}
			req = &tg.StoriesGetAllStoriesRequest{Next: true, State: nextState}
		default:
			return StoriesView{}, ErrStoriesUnconfirmed
		}
		if complete {
			break
		}
	}
	if !complete || !current() || ctx.Err() != nil {
		if !complete {
			return StoriesView{}, ErrStoriesUnavailable
		}
		return StoriesView{}, ErrStoriesStale
	}

	m.absorbEntities(users, chats)
	if !current() || ctx.Err() != nil {
		return StoriesView{}, ErrStoriesStale
	}
	meta := make(map[string]store.Peer)
	for _, raw := range users {
		if u, ok := raw.(*tg.User); ok && u != nil {
			if peer, ok := peerFromUser(u); ok {
				meta[peer.Key] = peer
			}
		}
	}
	for _, raw := range chats {
		switch c := raw.(type) {
		case *tg.Chat:
			if c != nil {
				peer := peerFromChat(c)
				meta[peer.Key] = peer
			}
		case *tg.Channel:
			if c != nil {
				peer := peerFromChannel(c)
				meta[peer.Key] = peer
			}
		}
	}

	peers := make([]cachedStoryPeer, 0, len(allPeers))
	seenPeer := make(map[string]bool, len(allPeers))
	cutoff := now()
	for i := range allPeers {
		ps := &allPeers[i]
		key, ok := PeerKey(ps.Peer)
		if !ok || seenPeer[key] {
			continue
		}
		kind, _, _ := strings.Cut(key, ":")
		if kind != store.KindUser && kind != store.KindChannel {
			continue
		}
		p, err := m.st.GetPeer(key)
		if err != nil || p.Deleted {
			if mp, ok := meta[key]; ok && !mp.Deleted {
				p = mp
			} else {
				p = store.Peer{Key: key, Kind: kind, Title: key}
			}
		}
		type slot struct {
			story cachedStory
			min   bool
		}
		slots := make([]slot, 0, len(ps.Stories))
		missing := make([]int, 0)
		missingSeen := map[int]bool{}
		for _, raw := range ps.Stories {
			switch item := raw.(type) {
			case *tg.StoryItem:
				if item == nil || item.ID <= 0 {
					continue
				}
				if item.ExpireDate > 0 && int64(item.ExpireDate) <= cutoff {
					continue
				}
				if item.Min {
					slots = append(slots, slot{story: placeholderStory(item.ID, item.Date, item.ExpireDate), min: true})
					if !missingSeen[item.ID] {
						missingSeen[item.ID] = true
						missing = append(missing, item.ID)
					}
					continue
				}
				cs, ok := parseStoryItem(item, cutoff)
				if !ok {
					continue
				}
				slots = append(slots, slot{story: cs})
			case *tg.StoryItemSkipped:
				if item == nil || item.ID <= 0 {
					continue
				}
				if item.ExpireDate > 0 && int64(item.ExpireDate) <= cutoff {
					continue
				}
				slots = append(slots, slot{story: placeholderStory(item.ID, item.Date, item.ExpireDate), min: true})
				if !missingSeen[item.ID] {
					missingSeen[item.ID] = true
					missing = append(missing, item.ID)
				}
			case *tg.StoryItemDeleted:
				// A deleted story is not active.
			}
		}
		if len(missing) > 0 {
			ip, err := m.inputPeer(key)
			if err != nil {
				return StoriesView{}, ErrStoriesUnavailable
			}
			if !current() || ctx.Err() != nil {
				return StoriesView{}, ErrStoriesStale
			}
			full, err := api.StoriesGetStoriesByID(ctx, &tg.StoriesGetStoriesByIDRequest{Peer: ip, ID: missing})
			if err != nil {
				return StoriesView{}, humanError(err)
			}
			if !current() || ctx.Err() != nil {
				return StoriesView{}, ErrStoriesStale
			}
			if full == nil {
				return StoriesView{}, ErrStoriesUnconfirmed
			}
			m.absorbEntities(full.Users, full.Chats)
			expanded := make(map[int]*tg.StoryItem, len(full.Stories))
			deleted := make(map[int]bool)
			for _, raw := range full.Stories {
				switch item := raw.(type) {
				case *tg.StoryItem:
					if item != nil && item.ID > 0 {
						expanded[item.ID] = item
					}
				case *tg.StoryItemDeleted:
					if item != nil {
						deleted[item.ID] = true
					}
				}
			}
			cutoff = now()
			for i := range slots {
				if !slots[i].min {
					continue
				}
				id := slots[i].story.view.ID
				if deleted[id] {
					slots[i].story.view.ID = 0
					continue
				}
				if item, ok := expanded[id]; ok && item != nil {
					if item.Min || (item.ExpireDate > 0 && int64(item.ExpireDate) <= cutoff) {
						slots[i].story.view.ID = 0
						continue
					}
					if cs, ok := parseStoryItem(item, cutoff); ok {
						slots[i].story = cs
					} else {
						slots[i].story.view.ID = 0
					}
				}
			}
		}
		out := cachedStoryPeer{
			peer:      safeStoryPeer(p),
			stories:   make([]cachedStory, 0, len(slots)),
			maxReadID: ps.MaxReadID,
		}
		if out.maxReadID < 0 {
			out.maxReadID = 0
		}
		for _, s := range slots {
			if s.story.view.ID <= 0 {
				continue
			}
			out.stories = append(out.stories, s.story)
		}
		if len(out.stories) == 0 {
			continue
		}
		sort.SliceStable(out.stories, func(i, j int) bool { return out.stories[i].view.ID < out.stories[j].view.ID })
		markStoryRead(&out)
		seenPeer[key] = true
		peers = append(peers, out)
	}
	sortStoryPeers(peers)

	// Carry local view bookkeeping across a refresh for stories that are still
	// the same active story.
	m.storiesMu.Lock()
	if !current() || ctx.Err() != nil {
		m.storiesMu.Unlock()
		return StoriesView{}, ErrStoriesStale
	}
	viewed := make(map[string]map[int]bool)
	if m.storySource.account == account && m.storySource.loaded && m.storySource.viewed != nil {
		keepByPeer := make(map[string][]int, len(peers))
		for _, peer := range peers {
			keepByPeer[peer.peer.Key] = make([]int, 0, len(peer.stories))
			for _, story := range peer.stories {
				if m.storySource.viewed[peer.peer.Key][story.view.ID] {
					keepByPeer[peer.peer.Key] = append(keepByPeer[peer.peer.Key], story.view.ID)
				}
			}
		}
		for key, ids := range keepByPeer {
			if len(ids) == 0 {
				continue
			}
			viewed[key] = make(map[int]bool, len(ids))
			for _, id := range ids {
				viewed[key][id] = true
			}
		}
	}
	m.storySource = storiesSource{account: account, state: nextState, loaded: true, peers: peers, viewed: viewed}
	view := buildStoriesView(m.storySource, now())
	m.storiesMu.Unlock()
	return view, nil
}

func placeholderStory(id, date, expire int) cachedStory {
	return cachedStory{view: StoryItemView{ID: id, Date: date, ExpireAt: expire, Unavailable: true}}
}

func parseStoryItem(item *tg.StoryItem, now int64) (cachedStory, bool) {
	if item == nil || item.ID <= 0 || item.ID > 1<<31-1 {
		return cachedStory{}, false
	}
	if item.Min || (item.ExpireDate > 0 && int64(item.ExpireDate) <= now) {
		return cachedStory{}, false
	}
	caption := item.Caption
	cs := cachedStory{view: StoryItemView{
		ID:       item.ID,
		Date:     item.Date,
		ExpireAt: item.ExpireDate,
		Caption:  profileText(caption, 2048, true),
		Views:    item.Views.ViewsCount,
	}}
	kind, info := mediaFromTG(item.Media)
	if !info.Missing && (kind == "photo" || kind == "video") && (info.PhotoID != 0 || info.DocID != 0) {
		cs.usable = true
		cs.media = info
		cs.view.MediaKind = kind
		cs.view.Width = info.W
		cs.view.Height = info.H
		cs.view.Duration = info.Duration
		if kind == "photo" {
			cs.view.HasThumb = info.PreviewType != "" || info.ThumbType != ""
		} else {
			cs.view.HasThumb = info.ThumbType != ""
		}
	} else {
		cs.view.Unavailable = true
	}
	return cs, true
}

func safeStoryPeer(p store.Peer) StoryPeerInfo {
	title := strings.TrimSpace(p.Title)
	if title == "" {
		title = p.Username
	}
	if title == "" {
		title = p.Key
	}
	return StoryPeerInfo{
		Key:      p.Key,
		Kind:     p.Kind,
		Title:    profileText(title, 120, false),
		Username: profileUsername(p.Username),
		Verified: p.Verified,
		Group:    p.Group,
	}
}

func markStoryRead(peer *cachedStoryPeer) {
	for i := range peer.stories {
		peer.stories[i].view.Read = peer.maxReadID > 0 && peer.stories[i].view.ID <= peer.maxReadID
	}
}

func hasUnreadStory(peer cachedStoryPeer) bool {
	for _, s := range peer.stories {
		if !(peer.maxReadID > 0 && s.view.ID <= peer.maxReadID) {
			return true
		}
	}
	return false
}

func latestStoryDate(peer cachedStoryPeer) int {
	latest := 0
	for _, s := range peer.stories {
		if s.view.Date > latest {
			latest = s.view.Date
		}
	}
	return latest
}

func sortStoryPeers(peers []cachedStoryPeer) {
	sort.SliceStable(peers, func(i, j int) bool {
		ui := hasUnreadStory(peers[i])
		uj := hasUnreadStory(peers[j])
		if ui != uj {
			return ui
		}
		di, dj := latestStoryDate(peers[i]), latestStoryDate(peers[j])
		if di != dj {
			return di > dj
		}
		return peers[i].peer.Key < peers[j].peer.Key
	})
}

func buildStoriesView(src storiesSource, now int64) StoriesView {
	out := StoriesView{Peers: make([]StoryPeerView, 0, len(src.peers))}
	for _, peer := range src.peers {
		view := StoryPeerView{Peer: peer.peer, MaxReadID: peer.maxReadID, Stories: make([]StoryItemView, 0, len(peer.stories))}
		for _, story := range peer.stories {
			if story.view.ExpireAt > 0 && int64(story.view.ExpireAt) <= now {
				continue
			}
			item := story.view
			item.Read = peer.maxReadID > 0 && item.ID <= peer.maxReadID
			if !item.Read {
				view.HasUnread = true
			}
			view.Stories = append(view.Stories, item)
		}
		if len(view.Stories) == 0 {
			continue
		}
		out.Peers = append(out.Peers, view)
	}
	return out
}

// MarkStoryViewed records that a story was actually displayed. A normal view
// asks Telegram to count the view and advance the peer's read marker only up
// to the highest contiguous story this session has displayed; it never jumps
// past an earlier unseen story. A ghost view sends neither call, the same
// mechanism Uno already uses for hidden message read receipts.
func (m *Manager) MarkStoryViewed(ctx context.Context, peerKey string, storyID int, ghost bool) (StoryViewResult, error) {
	client, current, account := m.storySession(ctx)
	if client == nil || !current() {
		return StoryViewResult{}, ErrStoriesOffline
	}
	return m.markStoryViewed(ctx, client.API(), current, account, peerKey, storyID, ghost, func() int64 { return time.Now().Unix() })
}

func (m *Manager) markStoryViewed(ctx context.Context, api storiesRPC, current func() bool, account int64, peerKey string, storyID int, ghost bool, now func() int64) (StoryViewResult, error) {
	if !current() || ctx.Err() != nil {
		return StoryViewResult{}, ErrStoriesStale
	}
	if !validStoryPeer(peerKey) || storyID <= 0 || storyID > 1<<31-1 {
		return StoryViewResult{}, ErrStoriesInvalid
	}
	m.storiesViewMu.Lock()
	defer m.storiesViewMu.Unlock()

	// Validate against the active snapshot before any network call.
	m.storiesMu.Lock()
	peerAt, storyAt := -1, -1
	if m.storySource.account == account && m.storySource.loaded {
		for i := range m.storySource.peers {
			if m.storySource.peers[i].peer.Key != peerKey {
				continue
			}
			peerAt = i
			for j := range m.storySource.peers[i].stories {
				if m.storySource.peers[i].stories[j].view.ID == storyID {
					storyAt = j
					break
				}
			}
			break
		}
	}
	if peerAt < 0 || storyAt < 0 {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesInvalid
	}
	story := m.storySource.peers[peerAt].stories[storyAt]
	if story.view.ExpireAt > 0 && int64(story.view.ExpireAt) <= now() {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesGone
	}
	if ghost {
		// Ghost viewing: no increment and no read receipt go to Telegram, and
		// the server-side read state is untouched. Still validate the story is
		// current so a stale click cannot claim success on a gone story.
		maxRead := m.storySource.peers[peerAt].maxReadID
		m.storiesMu.Unlock()
		return StoryViewResult{Peer: peerKey, StoryID: storyID, Ghost: true, Viewed: false, ReadMaxID: maxRead}, nil
	}
	if story.view.Unavailable || !story.usable {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesNoMedia
	}
	alreadyViewed := m.storySource.viewed != nil && m.storySource.viewed[peerKey] != nil && m.storySource.viewed[peerKey][storyID]
	ip, err := m.inputPeer(peerKey)
	if err != nil {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesInvalid
	}
	m.storiesMu.Unlock()

	if !alreadyViewed {
		if !current() || ctx.Err() != nil {
			return StoryViewResult{}, ErrStoriesStale
		}
		// The boolean says whether the view was counted. It does not change what
		// this machine shows: the story was displayed either way, so the read
		// marker below may advance. Some posters do not count views at all.
		if _, err := api.StoriesIncrementStoryViews(ctx, &tg.StoriesIncrementStoryViewsRequest{Peer: ip, ID: []int{storyID}}); err != nil {
			return StoryViewResult{}, humanError(err)
		}
		if !current() || ctx.Err() != nil {
			return StoryViewResult{}, ErrStoriesStale
		}
	}
	// Record the displayed story and compute the highest contiguous read
	// marker. An out-of-order view does not advance past the earlier gap.
	m.storiesMu.Lock()
	if m.storySource.account != account || !m.storySource.loaded {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesStale
	}
	peerAt, storyAt = -1, -1
	for i := range m.storySource.peers {
		if m.storySource.peers[i].peer.Key == peerKey {
			peerAt = i
			for j := range m.storySource.peers[i].stories {
				if m.storySource.peers[i].stories[j].view.ID == storyID {
					storyAt = j
					break
				}
			}
			break
		}
	}
	if peerAt < 0 || storyAt < 0 {
		m.storiesMu.Unlock()
		return StoryViewResult{}, ErrStoriesInvalid
	}
	if m.storySource.viewed == nil {
		m.storySource.viewed = make(map[string]map[int]bool)
	}
	if m.storySource.viewed[peerKey] == nil {
		m.storySource.viewed[peerKey] = make(map[int]bool)
	}
	m.storySource.viewed[peerKey][storyID] = true
	peer := &m.storySource.peers[peerAt]
	candidate := peer.maxReadID
	for _, s := range peer.stories {
		if s.view.ID <= candidate {
			continue
		}
		if !m.storySource.viewed[peerKey][s.view.ID] {
			break
		}
		candidate = s.view.ID
	}
	maxRead := peer.maxReadID
	m.storiesMu.Unlock()

	if candidate > maxRead {
		if !current() || ctx.Err() != nil {
			return StoryViewResult{}, ErrStoriesStale
		}
		// Hide read receipts covers stories as well as chats. A person who asked
		// Uno not to tell Telegram a chat was read has not asked it to tell
		// Telegram a story was read, and the same switch has to hold on both
		// paths - not only on the one where they picked ghost for this story.
		// The marker still advances here, so the ring on this machine matches
		// what was watched; Telegram is simply not told.
		if !m.Ghost().HideRead {
			if _, err := api.StoriesReadStories(ctx, &tg.StoriesReadStoriesRequest{Peer: ip, MaxID: candidate}); err != nil {
				return StoryViewResult{}, humanError(err)
			}
			if !current() || ctx.Err() != nil {
				return StoryViewResult{}, ErrStoriesStale
			}
		}
		m.storiesMu.Lock()
		if m.storySource.account == account && m.storySource.loaded {
			for i := range m.storySource.peers {
				if m.storySource.peers[i].peer.Key == peerKey && candidate > m.storySource.peers[i].maxReadID {
					m.storySource.peers[i].maxReadID = candidate
					markStoryRead(&m.storySource.peers[i])
				}
			}
			sortStoryPeers(m.storySource.peers)
		}
		maxRead = candidate
		m.storiesMu.Unlock()
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "stories"})
	}
	return StoryViewResult{Peer: peerKey, StoryID: storyID, Ghost: false, Viewed: true, ReadMaxID: maxRead}, nil
}

func validStoryPeer(key string) bool {
	kind, raw, ok := strings.Cut(key, ":")
	if !ok || (kind != store.KindUser && kind != store.KindChannel) {
		return false
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == raw
}

// StoryMedia downloads one story's photo or video into memory. The caller has
// no way to name a file reference or access hash, and the story is re-checked
// for the current account, active list entry and expiry both before and after
// the download: a late frame from a closed/switched account is discarded.
func (m *Manager) StoryMedia(ctx context.Context, peerKey string, storyID int, thumb bool) ([]byte, string, error) {
	client, current, account := m.storySession(ctx)
	if client == nil || !current() {
		return nil, "", ErrStoriesOffline
	}
	return m.storyMedia(ctx, current, account, peerKey, storyID, thumb, func() int64 { return time.Now().Unix() })
}

func (m *Manager) storyMedia(ctx context.Context, current func() bool, account int64, peerKey string, storyID int, thumb bool, now func() int64) ([]byte, string, error) {
	if !current() || ctx.Err() != nil {
		return nil, "", ErrStoriesStale
	}
	if !validStoryPeer(peerKey) || storyID <= 0 || storyID > 1<<31-1 {
		return nil, "", ErrStoriesInvalid
	}
	find := func() (cachedStory, bool) {
		m.storiesMu.Lock()
		defer m.storiesMu.Unlock()
		if m.storySource.account != account || !m.storySource.loaded {
			return cachedStory{}, false
		}
		for i := range m.storySource.peers {
			if m.storySource.peers[i].peer.Key != peerKey {
				continue
			}
			for j := range m.storySource.peers[i].stories {
				if m.storySource.peers[i].stories[j].view.ID == storyID {
					return m.storySource.peers[i].stories[j], true
				}
			}
			break
		}
		return cachedStory{}, false
	}
	story, found := find()
	if !found {
		return nil, "", ErrStoriesGone
	}
	if story.view.ExpireAt > 0 && int64(story.view.ExpireAt) <= now() {
		return nil, "", ErrStoriesGone
	}
	if !story.usable || (story.view.MediaKind != "photo" && story.view.MediaKind != "video") {
		return nil, "", ErrStoriesNoMedia
	}
	info := story.media
	if thumb {
		if story.view.MediaKind == "photo" && info.PreviewType == "" && info.ThumbType != "" {
			info.PreviewType = info.ThumbType
		}
		if info.PhotoID == 0 && info.ThumbType == "" {
			return nil, "", ErrNoMediaThumbnail
		}
	}
	loc, err := fileLocation(info, thumb)
	if err != nil {
		if thumb && errors.Is(err, ErrNoMediaThumbnail) {
			return nil, "", ErrNoMediaThumbnail
		}
		return nil, "", ErrStoriesNoMedia
	}
	build, err := m.mediaDownloader()
	if err != nil {
		return nil, "", ErrStoriesUnavailable
	}
	if !current() || ctx.Err() != nil {
		return nil, "", ErrStoriesStale
	}
	builder, err := build(loc)
	if err != nil {
		return nil, "", humanError(err)
	}
	// The cap has to hold while the bytes are arriving, not after they have all
	// arrived: a story that advertises half a gigabyte would be downloaded in
	// full and only then refused, which is the cost the cap exists to avoid.
	body := &cappedBuffer{max: storyMaxMediaBytes}
	if _, err := builder.Stream(ctx, body); err != nil {
		if errors.Is(err, errStoryTooLarge) {
			return nil, "", ErrStoriesUnavailable
		}
		return nil, "", humanError(err)
	}
	if body.buf.Len() == 0 {
		return nil, "", ErrStoriesUnconfirmed
	}
	// Re-check after the download: the story may have expired, been deleted or
	// arrived for another account while bytes were in flight.
	if !current() || ctx.Err() != nil {
		return nil, "", ErrStoriesStale
	}
	story, found = find()
	if !found {
		return nil, "", ErrStoriesGone
	}
	if story.view.ExpireAt > 0 && int64(story.view.ExpireAt) <= now() {
		return nil, "", ErrStoriesGone
	}
	if !story.usable {
		return nil, "", ErrStoriesNoMedia
	}
	data := body.buf.Bytes()
	return data, storyMime(info, thumb, data), nil
}

func storyMime(info MediaInfo, thumb bool, data []byte) string {
	if thumb || info.PhotoID != 0 || strings.HasPrefix(info.Mime, "image/") {
		if m := http.DetectContentType(data); strings.HasPrefix(m, "image/") {
			return m
		}
	}
	if info.Mime != "" {
		return info.Mime
	}
	return http.DetectContentType(data)
}

func (m *Manager) bindStories() {
	m.dispatcher.OnStory(func(_ context.Context, _ tg.Entities, update *tg.UpdateStory) error {
		if update == nil || update.Story == nil {
			return nil
		}
		m.applyStoryUpdate(update, time.Now().Unix())
		return nil
	})
	m.dispatcher.OnReadStories(func(_ context.Context, _ tg.Entities, update *tg.UpdateReadStories) error {
		if update == nil {
			return nil
		}
		key, ok := PeerKey(update.Peer)
		if !ok || update.MaxID <= 0 {
			return nil
		}
		m.applyReadStories(key, update.MaxID)
		return nil
	})
}

func (m *Manager) storyAccountReady() (int64, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.self == nil || m.self.ID <= 0 {
		return 0, false
	}
	return m.self.ID, true
}

func (m *Manager) applyStoryUpdate(update *tg.UpdateStory, now int64) {
	account, ready := m.storyAccountReady()
	if !ready {
		return
	}
	key, ok := PeerKey(update.Peer)
	if !ok {
		return
	}
	m.storiesMu.Lock()
	if !m.storySource.loaded || m.storySource.account != account {
		m.storiesMu.Unlock()
		return
	}
	peerAt := -1
	for i := range m.storySource.peers {
		if m.storySource.peers[i].peer.Key == key {
			peerAt = i
			break
		}
	}
	// Only peers already on the active shelf are updated: an update for a peer
	// Telegram hid or that is not in the active list must not leak into it.
	if peerAt < 0 {
		m.storiesMu.Unlock()
		return
	}
	peer := &m.storySource.peers[peerAt]
	var changed bool
	switch item := update.Story.(type) {
	case *tg.StoryItem:
		if item == nil || item.ID <= 0 {
			break
		}
		idx := -1
		for j := range peer.stories {
			if peer.stories[j].view.ID == item.ID {
				idx = j
				break
			}
		}
		if item.ExpireDate > 0 && int64(item.ExpireDate) <= now {
			if idx >= 0 {
				peer.stories = append(peer.stories[:idx], peer.stories[idx+1:]...)
				clearStoryViewed(m.storySource.viewed, key, item.ID)
				changed = true
			}
			break
		}
		if item.Min {
			if idx < 0 {
				peer.stories = append(peer.stories, placeholderStory(item.ID, item.Date, item.ExpireDate))
				changed = true
			}
			break
		}
		cs, ok := parseStoryItem(item, now)
		if !ok {
			break
		}
		if idx >= 0 {
			peer.stories[idx] = cs
		} else {
			peer.stories = append(peer.stories, cs)
		}
		changed = true
	case *tg.StoryItemSkipped:
		if item == nil || item.ID <= 0 || (item.ExpireDate > 0 && int64(item.ExpireDate) <= now) {
			break
		}
		found := false
		for j := range peer.stories {
			if peer.stories[j].view.ID == item.ID {
				found = true
				break
			}
		}
		if !found {
			peer.stories = append(peer.stories, placeholderStory(item.ID, item.Date, item.ExpireDate))
			changed = true
		}
	case *tg.StoryItemDeleted:
		if item == nil || item.ID <= 0 {
			break
		}
		for j := range peer.stories {
			if peer.stories[j].view.ID == item.ID {
				peer.stories = append(peer.stories[:j], peer.stories[j+1:]...)
				clearStoryViewed(m.storySource.viewed, key, item.ID)
				changed = true
				break
			}
		}
	default:
		return
	}
	if len(peer.stories) == 0 {
		m.storySource.peers = append(m.storySource.peers[:peerAt], m.storySource.peers[peerAt+1:]...)
		changed = true
	} else if changed {
		sort.SliceStable(peer.stories, func(i, j int) bool { return peer.stories[i].view.ID < peer.stories[j].view.ID })
		markStoryRead(peer)
		sortStoryPeers(m.storySource.peers)
	}
	m.storiesMu.Unlock()
	if changed && m.hub != nil {
		m.hub.Publish(Event{Type: "stories"})
	}
}

func clearStoryViewed(viewed map[string]map[int]bool, key string, id int) {
	if viewed == nil || viewed[key] == nil {
		return
	}
	delete(viewed[key], id)
	if len(viewed[key]) == 0 {
		delete(viewed, key)
	}
}

func (m *Manager) applyReadStories(key string, maxID int) {
	account, ready := m.storyAccountReady()
	if !ready {
		return
	}
	m.storiesMu.Lock()
	if !m.storySource.loaded || m.storySource.account != account {
		m.storiesMu.Unlock()
		return
	}
	changed := false
	for i := range m.storySource.peers {
		peer := &m.storySource.peers[i]
		if peer.peer.Key != key {
			continue
		}
		if maxID > peer.maxReadID {
			peer.maxReadID = maxID
			markStoryRead(peer)
			changed = true
		}
		break
	}
	if changed {
		sortStoryPeers(m.storySource.peers)
	}
	m.storiesMu.Unlock()
	if changed && m.hub != nil {
		m.hub.Publish(Event{Type: "stories"})
	}
}

// Compile-time check that the generated API satisfies the story contract.
var _ storiesRPC = (*tg.Client)(nil)
