package tg

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type commandReadFunc func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)

func (f commandReadFunc) UsersGetFullUser(ctx context.Context, req tg.InputUserClass) (*tg.UsersUserFull, error) {
	return f(ctx, req)
}

func commandFull() *tg.UsersUserFull {
	u := &tg.User{ID: 7}
	u.SetBot(true)
	info := tg.BotInfo{}
	info.SetUserID(7)
	info.SetCommands([]tg.BotCommand{
		{Command: "help", Description: "Useful help"},
		{Command: "bad command", Description: "bad"},
		{Command: "help", Description: "Duplicate"},
		{Command: "search_2", Description: "بحث\u202e <label>"},
		{Command: "upperCase", Description: "Invalid"},
		{Command: "empty_desc", Description: "\u0000"},
		{Command: "huge", Description: strings.Repeat("a", 1025)},
	})
	info.SetMenuButton(&tg.BotMenuButtonCommands{})
	full := tg.UserFull{ID: 7}
	full.SetBotInfo(info)
	return &tg.UsersUserFull{FullUser: full, Users: []tg.UserClass{u}}
}

func commandManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	for _, p := range []store.Peer{
		{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true, AccessHash: 91},
		{Key: "user:8", Kind: store.KindUser, ID: 8, AccessHash: 92},
		{Key: "chat:7", Kind: store.KindChat, ID: 7},
		{Key: "user:9", Kind: store.KindUser, ID: 9, Bot: true, Self: true, AccessHash: 93},
		{Key: "user:10", Kind: store.KindUser, ID: 10, Bot: true, Deleted: true, AccessHash: 94},
		{Key: "user:11", Kind: store.KindUser, ID: 11, Bot: true},
	} {
		if err := m.st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:7", MsgID: 12, Text: "Existing conversation"}); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestDot33BotCommandsReadOnly(t *testing.T) {
	m := commandManager(t)
	api := commandReadFunc(func(_ context.Context, req tg.InputUserClass) (*tg.UsersUserFull, error) {
		p, ok := req.(*tg.InputUser)
		if !ok || p.UserID != 7 || p.AccessHash != 91 {
			t.Fatalf("wrong read: %#v", req)
		}
		return commandFull(), nil
	})
	got, err := readBotCommands(t.Context(), m.st, api, "user:7", 99, func() bool { return true })
	want := &ChatBotCommands{Peer: "user:7", Menu: "commands", Commands: []ChatBotCommand{{Command: "help", Description: "Useful help"}, {Command: "search_2", Description: "بحث <label>"}}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("commands=%+v error=%v", got, err)
	}
	rows, err := m.st.Messages("user:7", 0, 20)
	if err != nil || len(rows) != 1 || rows[0].Text != "Existing conversation" {
		t.Fatalf("history changed: %+v %v", rows, err)
	}
}

func TestDot33BotCommandsAdmission(t *testing.T) {
	for _, key := range []string{"user:8", "chat:7", "user:9", "user:10", "user:11", "user:007", ""} {
		t.Run(key, func(t *testing.T) {
			m := commandManager(t)
			api := commandReadFunc(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
				t.Fatal("unexpected RPC")
				return nil, nil
			})
			got, err := readBotCommands(t.Context(), m.st, api, key, 99, func() bool { return true })
			if got != nil || !errors.Is(err, ErrBotCommandsUnavailable) {
				t.Fatalf("admitted non-bot: %+v %v", got, err)
			}
		})
	}
	for _, tc := range []struct {
		name   string
		modify func(*tg.UsersUserFull)
	}{
		{"foreign full", func(f *tg.UsersUserFull) { f.FullUser.ID = 8 }},
		{"blocked", func(f *tg.UsersUserFull) { f.FullUser.SetBlocked(true) }},
		{"missing live user", func(f *tg.UsersUserFull) { f.Users = nil }},
		{"foreign user", func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).ID = 8 }},
		{"not a bot", func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).SetBot(false) }},
		{"deleted", func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).SetDeleted(true) }},
		{"minimal", func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).SetMin(true) }},
		{"self", func(f *tg.UsersUserFull) { f.Users[0].(*tg.User).SetSelf(true) }},
		{"contradictory", func(f *tg.UsersUserFull) { f.Users = append(f.Users, &tg.UserEmpty{ID: 7}) }},
		{"foreign bot info", func(f *tg.UsersUserFull) {
			info, _ := f.FullUser.GetBotInfo()
			info.SetUserID(8)
			f.FullUser.SetBotInfo(info)
		}},
		{"missing bot info", func(f *tg.UsersUserFull) { f.FullUser = tg.UserFull{ID: 7} }},
		{"oversized", func(f *tg.UsersUserFull) {
			info, _ := f.FullUser.GetBotInfo()
			info.SetCommands(make([]tg.BotCommand, maxBotCommands+1))
			f.FullUser.SetBotInfo(info)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := commandManager(t)
			full := commandFull()
			tc.modify(full)
			api := commandReadFunc(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) { return full, nil })
			got, err := readBotCommands(t.Context(), m.st, api, "user:7", 99, func() bool { return true })
			if got != nil || !errors.Is(err, ErrBotCommandsUnavailable) {
				t.Fatalf("admitted wrong metadata: %+v %v", got, err)
			}
		})
	}
}

func TestDot33BotCommandsMenuAndEmpty(t *testing.T) {
	m := commandManager(t)
	full := commandFull()
	info := tg.BotInfo{}
	info.SetCommands([]tg.BotCommand{})
	info.SetMenuButton(&tg.BotMenuButton{Text: "External", URL: "https://example.invalid/private"})
	full.FullUser.SetBotInfo(info)
	api := commandReadFunc(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) { return full, nil })
	got, err := readBotCommands(t.Context(), m.st, api, "user:7", 99, func() bool { return true })
	if err != nil || got == nil || got.Menu != "web_app" || got.Commands == nil || len(got.Commands) != 0 {
		t.Fatalf("empty web app: %+v %v", got, err)
	}
	j, _ := json.Marshal(got)
	if strings.Contains(string(j), "http") || strings.Contains(string(j), "External") {
		t.Fatalf("exposed unsupported action: %s", j)
	}
	api = commandReadFunc(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) { return nil, errors.New("offline") })
	got, err = readBotCommands(t.Context(), m.st, api, "user:7", 99, func() bool { return true })
	if got != nil || !errors.Is(err, ErrBotCommandsUnavailable) {
		t.Fatalf("offline metadata presented: %+v %v", got, err)
	}
}

func TestDot33BotCommandsHeldRead(t *testing.T) {
	for _, mode := range []string{"retired", "canceled", "deleted", "replaced"} {
		t.Run(mode, func(t *testing.T) {
			m := commandManager(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var live atomic.Bool
			live.Store(true)
			entered, release := make(chan struct{}), make(chan struct{})
			api := commandReadFunc(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
				close(entered)
				<-release
				return commandFull(), nil
			})
			type result struct {
				v   *ChatBotCommands
				err error
			}
			done := make(chan result, 1)
			go func() { v, err := readBotCommands(ctx, m.st, api, "user:7", 99, live.Load); done <- result{v, err} }()
			<-entered
			switch mode {
			case "retired":
				live.Store(false)
			case "canceled":
				cancel()
			case "deleted":
				if err := m.st.UpsertPeer(store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true, Deleted: true, AccessHash: 91}); err != nil {
					close(release)
					t.Fatal(err)
				}
			case "replaced":
				if err := m.st.UpsertPeer(store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, Bot: true, AccessHash: 95}); err != nil {
					close(release)
					t.Fatal(err)
				}
			}
			close(release)
			r := <-done
			if r.v != nil || !errors.Is(r.err, ErrBotCommandsUnavailable) {
				t.Fatalf("late metadata accepted: %+v %v", r.v, r.err)
			}
		})
	}
}

func TestDot33BotCommandsSessionGuard(t *testing.T) {
	for _, mode := range []string{"run canceled", "same ID retirement", "epoch retired", "request canceled", "run absent"} {
		t.Run(mode, func(t *testing.T) {
			m := commandManager(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			run, stop := context.WithCancel(t.Context())
			defer stop()
			m.mu.Lock()
			m.client = new(telegram.Client)
			m.self = &Self{ID: 99}
			m.state = StateReady
			m.runContext = run
			m.mu.Unlock()
			if mode == "run absent" {
				m.mu.Lock()
				m.runContext = nil
				m.mu.Unlock()
				client, _, _, current := m.botCommandsReadSession(ctx)
				if client != nil || current() {
					t.Fatal("missing run admitted")
				}
				return
			}
			client, st, id, current := m.botCommandsReadSession(ctx)
			if client == nil || st != m.st || id != 99 || !current() {
				t.Fatal("live scope failed")
			}
			switch mode {
			case "run canceled":
				stop()
			case "same ID retirement":
				m.mu.Lock()
				m.self = &Self{ID: 99}
				m.mu.Unlock()
			case "epoch retired":
				m.mu.Lock()
				m.vaultScanEpoch++
				m.mu.Unlock()
			case "request canceled":
				cancel()
			}
			if current() {
				t.Fatal("retired scope still current")
			}
		})
	}
}
