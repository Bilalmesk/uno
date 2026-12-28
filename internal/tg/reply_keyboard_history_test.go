package tg

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

type replyKeyboardHistoryFixture struct {
	commandReadFunc
	historyWireFunc
}

func verifiedKeyboardHistory(t *testing.T, res tg.MessagesMessagesClass) replyKeyboardHistoryFixture {
	t.Helper()
	return replyKeyboardHistoryFixture{
		commandReadFunc: func(_ context.Context, raw tg.InputUserClass) (*tg.UsersUserFull, error) {
			u, ok := raw.(*tg.InputUser)
			if !ok || u == nil || u.UserID != 7 || u.AccessHash != 91 {
				t.Fatalf("wrong full user request: %#v", raw)
			}
			full := commandFull()
			full.FullUser = tg.UserFull{ID: 7}
			return full, nil
		},
		historyWireFunc: func(_ context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
			u, ok := req.Peer.(*tg.InputPeerUser)
			if !ok || u == nil || u.UserID != 7 || u.AccessHash != 91 || req.Limit != 100 ||
				req.OffsetID != 0 || req.OffsetDate != 0 || req.AddOffset != 0 || req.MinID != 0 || req.MaxID != 0 || req.Hash != 0 {
				t.Fatalf("wrong newest request: %#v", req)
			}
			return res, nil
		},
	}
}

func keyboardHistorySlice(rows []tg.MessageClass, count int) *tg.MessagesMessagesSlice {
	s := &tg.MessagesMessagesSlice{Messages: rows, Count: count}
	s.SetOffsetIDOffset(0)
	return s
}

func TestReplyKeyboardFreshHistoryProjection(t *testing.T) {
	var partial []tg.MessageClass
	for i := 1000; i > 900; i-- {
		partial = append(partial, keyboardMessage(i, nil))
	}
	partial[0] = keyboardPlain(1000)
	for _, tc := range []struct {
		name string
		res  tg.MessagesMessagesClass
		want replyKeyboardState
		id   int
	}{
		{"full exact", &tg.MessagesMessages{Messages: []tg.MessageClass{keyboardMessage(30, nil), keyboardPlain(10)}}, replyKeyboardActive, 10},
		{"full empty", &tg.MessagesMessages{}, replyKeyboardAbsent, 0},
		{"full no markup", &tg.MessagesMessages{Messages: []tg.MessageClass{keyboardMessage(30, nil)}}, replyKeyboardAbsent, 0},
		{"slice exact exhausted", keyboardHistorySlice([]tg.MessageClass{keyboardMessage(30, nil)}, 1), replyKeyboardAbsent, 0},
		{"slice exact partial", keyboardHistorySlice(partial, 150), replyKeyboardActive, 1000},
		{"latest hide", &tg.MessagesMessages{Messages: []tg.MessageClass{keyboardMessage(30, &tg.ReplyKeyboardHide{}), keyboardPlain(10)}}, replyKeyboardHidden, 30},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := commandManager(t)
			got, err := m.readReplyKeyboardHistory(t.Context(), m.st, verifiedKeyboardHistory(t, tc.res), "user:7", 99, func() bool { return true })
			if err != nil || got.State != tc.want || got.MessageID != tc.id || got.AccountID != 99 || got.BotID != 7 {
				t.Fatalf("fresh history: %+v %v", got, err)
			}
			rows, err := m.st.Messages("user:7", 0, 100)
			if err != nil || len(rows) != 1 || rows[0].MsgID != 12 || rows[0].Text != "Existing conversation" {
				t.Fatalf("history reader wrote or used cache: %+v %v", rows, err)
			}
		})
	}
	partial[0] = keyboardMessage(1000, nil)
	m := commandManager(t)
	got, err := m.readReplyKeyboardHistory(t.Context(), m.st, verifiedKeyboardHistory(t, keyboardHistorySlice(partial, 150)), "user:7", 99, func() bool { return true })
	if err != nil || got.State != replyKeyboardUnknown {
		t.Fatalf("partial without markup was called absent: %+v %v", got, err)
	}
}

func TestReplyKeyboardFreshHistoryBadEnvelope(t *testing.T) {
	row := keyboardPlain(10)
	badOffset := keyboardHistorySlice([]tg.MessageClass{row}, 1)
	badOffset.SetOffsetIDOffset(3)
	inexact := keyboardHistorySlice([]tg.MessageClass{row}, 1)
	inexact.Inexact = true
	rate := keyboardHistorySlice([]tg.MessageClass{row}, 1)
	rate.SetNextRate(0)
	foreign := keyboardPlain(9)
	foreign.PeerID = &tg.PeerUser{UserID: 8}
	newest := keyboardPlain(20)
	newest.Date = 99
	for _, tc := range []struct {
		name string
		res  tg.MessagesMessagesClass
	}{
		{"nil", nil},
		{"typed nil", (*tg.MessagesMessages)(nil)},
		{"not modified", &tg.MessagesMessagesNotModified{Count: 1}},
		{"channel envelope", &tg.MessagesChannelMessages{Messages: []tg.MessageClass{row}, Count: 1}},
		{"offset unknown", &tg.MessagesMessagesSlice{Count: 1, Messages: []tg.MessageClass{row}}},
		{"offset foreign", badOffset},
		{"inexact", inexact},
		{"search rate", rate},
		{"empty slice", keyboardHistorySlice(nil, 0)},
		{"count too small", keyboardHistorySlice([]tg.MessageClass{row}, 0)},
		{"short partial", keyboardHistorySlice([]tg.MessageClass{row}, 2)},
		{"too many", &tg.MessagesMessages{Messages: make([]tg.MessageClass, 101)}},
		{"duplicate", &tg.MessagesMessages{Messages: []tg.MessageClass{row, row}}},
		{"ascending IDs", &tg.MessagesMessages{Messages: []tg.MessageClass{row, newest}}},
		{"ascending dates", &tg.MessagesMessages{Messages: []tg.MessageClass{newest, row}}},
		{"foreign peer", &tg.MessagesMessages{Messages: []tg.MessageClass{row, foreign}}},
		{"placeholder", &tg.MessagesMessages{Messages: []tg.MessageClass{row, &tg.MessageEmpty{ID: 9}}}},
		{"contradictory user", &tg.MessagesMessages{Messages: []tg.MessageClass{row}, Users: []tg.UserClass{&tg.UserEmpty{ID: 7}}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := commandManager(t)
			got, err := m.readReplyKeyboardHistory(t.Context(), m.st, verifiedKeyboardHistory(t, tc.res), "user:7", 99, func() bool { return true })
			if !errors.Is(err, errReplyKeyboardUnavailable) || got.State != replyKeyboardUnknown || got.MessageID != 0 {
				t.Fatalf("accepted malformed envelope: %+v %v", got, err)
			}
		})
	}
}

func TestReplyKeyboardFreshHistoryRequestBoundary(t *testing.T) {
	peer := store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true, AccessHash: 91}
	for name, mutate := range map[string]func(*tg.MessagesGetHistoryRequest){
		"older ID":     func(r *tg.MessagesGetHistoryRequest) { r.OffsetID = 1 },
		"older date":   func(r *tg.MessagesGetHistoryRequest) { r.OffsetDate = 1 },
		"skip":         func(r *tg.MessagesGetHistoryRequest) { r.AddOffset = 1 },
		"minimum":      func(r *tg.MessagesGetHistoryRequest) { r.MinID = 1 },
		"maximum":      func(r *tg.MessagesGetHistoryRequest) { r.MaxID = 1 },
		"hash":         func(r *tg.MessagesGetHistoryRequest) { r.Hash = 1 },
		"limit":        func(r *tg.MessagesGetHistoryRequest) { r.Limit = 101 },
		"other peer":   func(r *tg.MessagesGetHistoryRequest) { r.Peer = &tg.InputPeerUser{UserID: 8, AccessHash: 91} },
		"other access": func(r *tg.MessagesGetHistoryRequest) { r.Peer = &tg.InputPeerUser{UserID: 7, AccessHash: 92} },
	} {
		t.Run(name, func(t *testing.T) {
			req := &tg.MessagesGetHistoryRequest{Peer: &tg.InputPeerUser{UserID: 7, AccessHash: 91}, Limit: 100}
			mutate(req)
			if s, ok := replyKeyboardHistorySnapshot(req, &tg.MessagesMessages{}, 99, peer); ok || s.VerifiedPrefix {
				t.Fatalf("accepted unproven request: %+v", s)
			}
		})
	}
}

func TestReplyKeyboardFreshHistoryIdentity(t *testing.T) {
	for _, key := range []string{"user:8", "chat:7", "user:9", "user:10", "user:11", "user:007", ""} {
		t.Run(key, func(t *testing.T) {
			m := commandManager(t)
			rpc := replyKeyboardHistoryFixture{
				commandReadFunc: func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
					t.Fatal("unexpected full request")
					return nil, nil
				},
			}
			got, err := m.readReplyKeyboardHistory(t.Context(), m.st, rpc, key, 99, func() bool { return true })
			if !errors.Is(err, errReplyKeyboardUnavailable) || got.State != replyKeyboardUnknown {
				t.Fatalf("invalid target: %+v %v", got, err)
			}
		})
	}
	for name, mutate := range map[string]func(*tg.UsersUserFull){
		"foreign":     func(f *tg.UsersUserFull) { f.FullUser.ID = 8 },
		"blocked":     func(f *tg.UsersUserFull) { f.FullUser.Blocked = true },
		"missing":     func(f *tg.UsersUserFull) { f.Users = nil },
		"duplicate":   func(f *tg.UsersUserFull) { f.Users = append(f.Users, f.Users[0]) },
		"empty":       func(f *tg.UsersUserFull) { f.Users = append(f.Users, &tg.UserEmpty{ID: 7}) },
		"not a bot":   func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).Bot = false },
		"min":         func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).Min = true },
		"deleted":     func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).Deleted = true },
		"self":        func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).Self = true },
		"access hash": func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).AccessHash = 92 },
	} {
		t.Run(name, func(t *testing.T) {
			m := commandManager(t)
			full := commandFull()
			mutate(full)
			rpc := replyKeyboardHistoryFixture{
				commandReadFunc: func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) { return full, nil },
				historyWireFunc: func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
					t.Fatal("unexpected history read")
					return nil, nil
				},
			}
			got, err := m.readReplyKeyboardHistory(t.Context(), m.st, rpc, "user:7", 99, func() bool { return true })
			if !errors.Is(err, errReplyKeyboardUnavailable) || got.State != replyKeyboardUnknown {
				t.Fatalf("invalid identity: %+v %v", got, err)
			}
		})
	}
}

func TestReplyKeyboardFreshHistoryHeldSession(t *testing.T) {
	for _, phase := range []string{"full", "history"} {
		for _, mode := range []string{"view retired", "same ID", "client", "state", "epoch", "run canceled", "request canceled", "peer replaced"} {
			t.Run(phase+"/"+mode, func(t *testing.T) {
				m := commandManager(t)
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				run, stop := context.WithCancel(t.Context())
				defer stop()
				m.mu.Lock()
				m.client, m.self, m.state, m.runContext = new(telegram.Client), &Self{ID: 99}, StateReady, run
				m.mu.Unlock()
				client, st, account, current := m.botCommandsReadSession(ctx)
				if client == nil || st == nil || account != 99 || !current() {
					t.Fatal("missing scope")
				}
				var view atomic.Bool
				view.Store(true)
				entered, release := make(chan struct{}), make(chan struct{})
				rpc := replyKeyboardHistoryFixture{
					commandReadFunc: func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
						if phase == "full" {
							close(entered)
							<-release
						}
						return commandFull(), nil
					},
					historyWireFunc: func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
						if phase == "full" {
							t.Error("read history after retirement during identity")
							return nil, errors.New("late history")
						}
						close(entered)
						<-release
						return &tg.MessagesMessages{Messages: []tg.MessageClass{keyboardPlain(10)}}, nil
					},
				}
				type result struct {
					out replyKeyboardProjection
					err error
				}
				done := make(chan result, 1)
				go func() {
					out, err := m.readReplyKeyboardHistory(ctx, st, rpc, "user:7", account, func() bool { return view.Load() && current() })
					done <- result{out, err}
				}()
				<-entered
				switch mode {
				case "view retired":
					view.Store(false)
				case "same ID":
					m.mu.Lock()
					m.self = &Self{ID: 99}
					m.mu.Unlock()
				case "client":
					m.mu.Lock()
					m.client = new(telegram.Client)
					m.mu.Unlock()
				case "state":
					m.mu.Lock()
					m.state = StateNeedPhone
					m.mu.Unlock()
				case "epoch":
					m.mu.Lock()
					m.vaultScanEpoch++
					m.mu.Unlock()
				case "run canceled":
					stop()
				case "request canceled":
					cancel()
				case "peer replaced":
					if err := st.UpsertPeer(store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true, AccessHash: 95}); err != nil {
						close(release)
						t.Fatal(err)
					}
				}
				close(release)
				got := <-done
				if !errors.Is(got.err, errReplyKeyboardUnavailable) || got.out.State != replyKeyboardUnknown || got.out.MessageID != 0 {
					t.Fatalf("late response accepted: %+v", got)
				}
			})
		}
	}
}

func TestReplyKeyboardFreshHistoryFloodGate(t *testing.T) {
	m := commandManager(t)
	rpc := verifiedKeyboardHistory(t, &tg.MessagesMessages{Messages: []tg.MessageClass{keyboardPlain(10)}})
	call := rpc.historyWireFunc
	calls := 0
	rpc.historyWireFunc = func(ctx context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		calls++
		if calls == 1 {
			return nil, tgerr.New(420, "FLOOD_WAIT_0")
		}
		return call(ctx, req)
	}
	got, err := m.readReplyKeyboardHistory(t.Context(), m.st, rpc, "user:7", 99, func() bool { return true })
	if err != nil || got.State != replyKeyboardActive || calls != 2 {
		t.Fatalf("shared gate did not retry exact read: %+v %v calls=%d", got, err, calls)
	}
	if _, reason := m.gate.Until(); reason != "history flood wait" {
		t.Fatalf("no shared gate receipt: %q", reason)
	}
}
