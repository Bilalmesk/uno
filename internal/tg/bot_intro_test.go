package tg

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type botFixtureAPI struct {
	history  tg.MessagesMessagesClass
	full     *tg.UsersUserFull
	fetchErr error
	send     func(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error)
	mu       sync.Mutex
	ids      []int64
}

func (f *botFixtureAPI) MessagesGetHistory(_ context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	if p, ok := req.Peer.(*tg.InputPeerUser); !ok || p.UserID != 7 || req.Limit != 1 || req.OffsetID != 0 {
		return nil, errors.New("unexpected bot history window")
	}
	return f.history, f.fetchErr
}

func (f *botFixtureAPI) UsersGetFullUser(_ context.Context, req tg.InputUserClass) (*tg.UsersUserFull, error) {
	if p, ok := req.(*tg.InputUser); !ok || p.UserID != 7 {
		return nil, errors.New("unexpected bot info target")
	}
	return f.full, nil
}

func (f *botFixtureAPI) MessagesSendMessage(ctx context.Context, req *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
	if p, ok := req.Peer.(*tg.InputPeerUser); !ok || p.UserID != 7 || req.Message != "/start" || req.RandomID <= 0 {
		return nil, errors.New("wrong target or command")
	}
	f.mu.Lock()
	f.ids = append(f.ids, req.RandomID)
	f.mu.Unlock()
	if f.send != nil {
		return f.send(ctx, req)
	}
	return &tg.UpdateShortSentMessage{ID: 88, Date: 99, Out: true}, nil
}

func botFixture(t *testing.T) (*Manager, *botFixtureAPI) {
	t.Helper()
	m := dialogPageManager(t)
	for _, peer := range []store.Peer{
		{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true},
		{Key: "user:8", Kind: store.KindUser, ID: 8},
		{Key: "chat:7", Kind: store.KindChat, ID: 7},
	} {
		if err := m.st.UpsertPeer(peer); err != nil {
			t.Fatal(err)
		}
	}
	full := tg.UserFull{ID: 7}
	full.SetBotInfo(tg.BotInfo{UserID: 7, Description: "What the fixture does."})
	return m, &botFixtureAPI{history: &tg.MessagesMessages{}, full: &tg.UsersUserFull{FullUser: full}}
}

func TestBotIntroRequiresDefinitiveLiveEmptyHistory(t *testing.T) {
	m, api := botFixture(t)
	ctx := context.Background()
	for _, tc := range []struct {
		name    string
		history tg.MessagesMessagesClass
		isEmpty bool
	}{
		{"ordinary empty", &tg.MessagesMessages{}, true},
		{"definitively empty slice", &tg.MessagesMessagesSlice{}, true},
		{"inexact total", &tg.MessagesMessagesSlice{Inexact: true}, false},
		{"service message", &tg.MessagesMessages{Messages: []tg.MessageClass{&tg.MessageService{ID: 1}}}, false},
		{"empty partial slice", &tg.MessagesMessagesSlice{Count: 10}, false},
		{"not modified", &tg.MessagesMessagesNotModified{}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api.history = tc.history
			intro, err := m.botIntro(ctx, api, "user:7")
			if err != nil || (intro != nil) != tc.isEmpty {
				t.Fatalf("intro = %+v, err = %v, want empty = %v", intro, err, tc.isEmpty)
			}
			if intro != nil && (len(intro.Attempt) != 32 || intro.Description != "What the fixture does.") {
				t.Fatalf("missing bot details: %+v", intro)
			}
		})
	}
	api.history = &tg.MessagesMessages{}
	for _, key := range []string{"user:8", "chat:7"} {
		if intro, err := m.botIntro(ctx, api, key); intro != nil || err != nil {
			t.Fatalf("non-bot started: %+v %v", intro, err)
		}
	}
	api.fetchErr = errors.New("offline")
	if intro, err := m.botIntro(ctx, api, "user:7"); intro != nil || err == nil {
		t.Fatalf("offline empty cache treated as eligible: %+v %v", intro, err)
	}
	api.fetchErr = nil
	api.full.FullUser.Blocked = true
	if intro, err := m.botIntro(ctx, api, "user:7"); intro != nil || err != nil {
		t.Fatalf("blocked bot treated as eligible: %+v %v", intro, err)
	}
	if len(api.ids) != 0 {
		t.Fatal("checking bot eligibility sent a command")
	}
}

func TestBotStartPinsAttemptAndReusesRandomIDAfterAmbiguity(t *testing.T) {
	m, api := botFixture(t)
	ctx := context.Background()
	intro, err := m.botIntro(ctx, api, "user:7")
	if err != nil || intro == nil {
		t.Fatalf("preview = %+v %v", intro, err)
	}
	if _, err := m.startPlainBot(ctx, api, "user:8", intro.Attempt); !errors.Is(err, ErrBotIntroStale) {
		t.Fatalf("other peer used the attempt: %v", err)
	}
	other := &botFixtureAPI{history: api.history, full: api.full}
	if _, err := m.startPlainBot(ctx, other, "user:7", intro.Attempt); !errors.Is(err, ErrBotIntroStale) {
		t.Fatalf("other profile used the attempt: %v", err)
	}
	if len(api.ids) != 0 {
		t.Fatal("mismatched attempts sent a command")
	}
	api.send = func(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
		return nil, errors.New("interrupted after send")
	}
	if _, err := m.startPlainBot(ctx, api, "user:7", intro.Attempt); err == nil {
		t.Fatal("interrupted send reported success")
	}
	again, err := m.botIntro(ctx, api, "user:7")
	if err != nil || again == nil || again.Attempt != intro.Attempt {
		t.Fatalf("refresh discarded ambiguous attempt: %+v %v", again, err)
	}
	api.send = nil
	result, err := m.startPlainBot(ctx, api, "user:7", again.Attempt)
	if err != nil || result.Message == nil || result.Message.MsgID != 88 || result.Message.Text != "/start" {
		t.Fatalf("confirmed result = %+v %v", result, err)
	}
	if len(api.ids) != 2 || api.ids[0] != api.ids[1] {
		t.Fatalf("explicit retry used a new Telegram ID: %v", api.ids)
	}
	if r, err := m.startPlainBot(ctx, api, "user:7", again.Attempt); err != nil || !r.Already || len(api.ids) != 2 {
		t.Fatalf("settled attempt was sent again: %+v %v", r, err)
	}
}

func TestBotStartRechecksRemoteHistoryBeforeSending(t *testing.T) {
	m, api := botFixture(t)
	ctx := context.Background()
	intro, err := m.botIntro(ctx, api, "user:7")
	if err != nil || intro == nil {
		t.Fatalf("preview = %+v %v", intro, err)
	}
	api.history = &tg.MessagesMessages{Messages: []tg.MessageClass{&tg.Message{ID: 200}}}
	if result, err := m.startPlainBot(ctx, api, "user:7", intro.Attempt); err != nil || !result.Already || len(api.ids) != 0 {
		t.Fatalf("start ignored a message from another client: %+v %v %v", result, err, api.ids)
	}
}

func TestConcurrentBotStartOnlyIssuesOneSend(t *testing.T) {
	m, api := botFixture(t)
	ctx := context.Background()
	intro, err := m.botIntro(ctx, api, "user:7")
	if err != nil || intro == nil {
		t.Fatalf("preview = %+v %v", intro, err)
	}
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	api.send = func(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
		close(entered)
		<-release
		return &tg.Updates{}, nil
	}
	go func() {
		_, err := m.startPlainBot(ctx, api, "user:7", intro.Attempt)
		done <- err
	}()
	<-entered
	if _, err := m.startPlainBot(ctx, api, "user:7", intro.Attempt); !errors.Is(err, ErrBotStarting) {
		close(release)
		t.Fatalf("duplicate click did not stop: %v", err)
	}
	close(release)
	if err := <-done; err != nil || len(api.ids) != 1 {
		t.Fatalf("wanted one send, got %v %v", api.ids, err)
	}
}

func TestCanceledBotStartCannotPost(t *testing.T) {
	m, api := botFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	intro, err := m.botIntro(ctx, api, "user:7")
	if err != nil || intro == nil {
		cancel()
		t.Fatalf("preview = %+v %v", intro, err)
	}
	cancel() // Profile retired or request was canceled before this send.
	if _, err := m.startPlainBot(ctx, api, "user:7", intro.Attempt); !errors.Is(err, context.Canceled) || len(api.ids) != 0 {
		t.Fatalf("canceled request sent to the bot: %v %v", err, api.ids)
	}
}

type linkedBotFixture struct {
	requests []*tg.MessagesStartBotRequest
	err      error
}

func (f *linkedBotFixture) MessagesStartBot(_ context.Context, req *tg.MessagesStartBotRequest) (tg.UpdatesClass, error) {
	f.requests = append(f.requests, req)
	return &tg.Updates{}, f.err
}

func TestLinkedBotStartIsExplicitAndBoundToExactTarget(t *testing.T) {
	m, _ := botFixture(t)
	api := &linkedBotFixture{}
	ctx := context.Background()
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:7", MsgID: 10, Text: "Earlier chat"}); err != nil {
		t.Fatal(err)
	}
	for _, param := range []string{"", "bad param", "bad/param", "12345678901234567890123456789012345678901234567890123456789012345"} {
		if _, err := m.prepareLinkedBot(api, "user:7", param); !errors.Is(err, ErrBotIntroStale) {
			t.Fatalf("accepted invalid parameter %q: %v", param, err)
		}
	}
	if _, err := m.prepareLinkedBot(api, "user:8", "case_A-1"); !errors.Is(err, ErrBotIntroStale) {
		t.Fatalf("accepted ordinary user: %v", err)
	}
	attempt, err := m.prepareLinkedBot(api, "user:7", "case_A-1")
	if err != nil || len(attempt) != 32 || len(api.requests) != 0 {
		t.Fatalf("opening the link did not remain read-only: %v", err)
	}
	for _, tc := range []struct {
		api         *linkedBotFixture
		peer, token string
	}{
		{api, "user:8", attempt}, {api, "chat:7", attempt}, {&linkedBotFixture{}, "user:7", attempt},
		{api, "user:7", "not-the-token"},
	} {
		if _, err := m.startLinkedBot(ctx, tc.api, tc.peer, tc.token); !errors.Is(err, ErrBotIntroStale) {
			t.Fatalf("accepted stale or mismatched context: %v", err)
		}
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.startLinkedBot(cancelled, api, "user:7", attempt); !errors.Is(err, context.Canceled) || len(api.requests) != 0 {
		t.Fatalf("RPC started without a current context: %v", err)
	}
	api.err = errors.New("uncertain response")
	if _, err := m.startLinkedBot(ctx, api, "user:7", attempt); err == nil {
		t.Fatal("uncertain response presented as success")
	}
	reopened, err := m.prepareLinkedBot(api, "user:7", "case_A-1")
	if err != nil || reopened != attempt || len(api.requests) != 1 {
		t.Fatalf("reopening must not send or assign a new attempt: %v", err)
	}
	api.err = nil
	if _, err := m.startLinkedBot(ctx, api, "user:7", reopened); err != nil {
		t.Fatal(err)
	}
	if r, err := m.startLinkedBot(ctx, api, "user:7", reopened); err != nil || !r.Already || len(api.requests) != 2 {
		t.Fatalf("duplicate click sent another command: %+v, %v", r, err)
	}
	for _, req := range api.requests {
		bot, botOK := req.Bot.(*tg.InputUser)
		peer, peerOK := req.Peer.(*tg.InputPeerUser)
		if !botOK || !peerOK || bot.UserID != 7 || peer.UserID != 7 || req.StartParam != "case_A-1" ||
			req.RandomID <= 0 || req.RandomID != api.requests[0].RandomID {
			t.Fatalf("incorrect Telegram request: %+v", req)
		}
	}
	m.botStarts.items["link:"+attempt].expires = time.Now().Add(-time.Second)
	if _, err := m.startLinkedBot(ctx, api, "user:7", attempt); !errors.Is(err, ErrBotIntroStale) {
		t.Fatalf("accepted expired attempt: %v", err)
	}
}
