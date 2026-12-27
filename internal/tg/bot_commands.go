package tg

import (
	"context"
	"errors"
	"regexp"
	"strconv"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var ErrBotCommandsUnavailable = errors.New("Bot commands are unavailable.")

const maxBotCommands = 100

type ChatBotCommand struct {
	Command     string `json:"command"`
	Description string `json:"description"`
}

// ChatBotCommands is a read-only projection. Menu is default, commands,
// web_app or unsupported. No external URL or launch authority is returned.
type ChatBotCommands struct {
	Peer     string           `json:"peer"`
	Menu     string           `json:"menu"`
	Commands []ChatBotCommand `json:"commands"`
}

type botCommandsRPC interface {
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
}

var botCommandName = regexp.MustCompile("^[a-z0-9_]{1,32}$")

// BotCommands uses an exact live direct-bot read, not BotIntro's Start gate.
func (m *Manager) BotCommands(ctx context.Context, key string) (*ChatBotCommands, error) {
	client, st, selfID, current := m.botCommandsReadSession(ctx)
	if client == nil || !current() {
		return nil, ErrBotCommandsUnavailable
	}
	return readBotCommands(ctx, st, client.API(), key, selfID, current)
}

// Snapshot the same client/self identity used by linkReadSession, with the
// account retirement epoch, store, and active run context as additional guards.
func (m *Manager) botCommandsReadSession(ctx context.Context) (*telegram.Client, *store.Store, int64, func() bool) {
	m.mu.Lock()
	client, self, st, epoch, run := m.client, m.self, m.st, m.vaultScanEpoch, m.runContext
	ready := m.state == StateReady && m.logoutCleanup == 0
	m.mu.Unlock()
	if !ready || client == nil || self == nil || self.ID <= 0 || st == nil || run == nil || run.Err() != nil || ctx.Err() != nil {
		return nil, nil, 0, func() bool { return false }
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && run.Err() == nil && m.runContext != nil && m.runContext.Err() == nil &&
			m.client == client && m.self == self && m.st == st &&
			m.vaultScanEpoch == epoch && m.state == StateReady && m.logoutCleanup == 0
	}
	return client, st, self.ID, current
}

func eligibleCommandBot(p store.Peer, key string, selfID int64) bool {
	return p.Kind == store.KindUser && p.Bot && !p.Self && !p.Deleted &&
		p.ID > 0 && p.ID != selfID && p.AccessHash != 0 && key == "user:"+strconv.FormatInt(p.ID, 10)
}

func readBotCommands(ctx context.Context, st *store.Store, rpc botCommandsRPC, key string, selfID int64, current func() bool) (*ChatBotCommands, error) {
	if ctx.Err() != nil || !current() {
		return nil, ErrBotCommandsUnavailable
	}
	peer, err := st.GetPeer(key)
	if err != nil || !eligibleCommandBot(peer, key, selfID) || !current() || ctx.Err() != nil {
		return nil, ErrBotCommandsUnavailable
	}
	full, err := rpc.UsersGetFullUser(ctx, &tg.InputUser{UserID: peer.ID, AccessHash: peer.AccessHash})
	if ctx.Err() != nil || !current() || err != nil || full == nil || full.FullUser.ID != peer.ID || full.FullUser.Blocked {
		return nil, ErrBotCommandsUnavailable
	}

	// Require the actual live, complete matching user; a stale cached Bot bit
	// alone cannot authorize a command menu. Reject contradictory matching rows.
	found := false
	for _, raw := range full.Users {
		switch u := raw.(type) {
		case *tg.User:
			if u == nil || u.ID != peer.ID {
				continue
			}
			if u.Min || u.Deleted || u.Self || !u.Bot {
				return nil, ErrBotCommandsUnavailable
			}
			found = true
		case *tg.UserEmpty:
			if u != nil && u.ID == peer.ID {
				return nil, ErrBotCommandsUnavailable
			}
		}
	}
	if !found {
		return nil, ErrBotCommandsUnavailable
	}
	info, ok := full.FullUser.GetBotInfo()
	if !ok {
		return nil, ErrBotCommandsUnavailable
	}
	if id, known := info.GetUserID(); known && id != peer.ID {
		return nil, ErrBotCommandsUnavailable
	}

	out := &ChatBotCommands{Peer: key, Menu: "default", Commands: make([]ChatBotCommand, 0)}
	if menu, known := info.GetMenuButton(); known {
		switch v := menu.(type) {
		case *tg.BotMenuButtonDefault:
			if v == nil {
				return nil, ErrBotCommandsUnavailable
			}
		case *tg.BotMenuButtonCommands:
			if v == nil {
				return nil, ErrBotCommandsUnavailable
			}
			out.Menu = "commands"
		case *tg.BotMenuButton:
			if v == nil {
				return nil, ErrBotCommandsUnavailable
			}
			out.Menu = "web_app"
		default:
			out.Menu = "unsupported"
		}
	}
	if commands, known := info.GetCommands(); known {
		if len(commands) > maxBotCommands {
			return nil, ErrBotCommandsUnavailable
		}
		seen := make(map[string]bool, len(commands))
		for _, c := range commands {
			if !botCommandName.MatchString(c.Command) || seen[c.Command] || len(c.Description) > 1024 {
				continue
			}
			desc := profileText(c.Description, 256, false)
			if desc == "" {
				continue
			}
			seen[c.Command] = true
			out.Commands = append(out.Commands, ChatBotCommand{Command: c.Command, Description: desc})
		}
	}
	// A deletion, identity/access-hash change, or session retirement while
	// the RPC was held must win over this older answer.
	now, err := st.GetPeer(key)
	if err != nil || !eligibleCommandBot(now, key, selfID) || now.AccessHash != peer.AccessHash ||
		ctx.Err() != nil || !current() {
		return nil, ErrBotCommandsUnavailable
	}
	return out, nil
}
