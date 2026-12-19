package tg

import (
	"strconv"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/gotd/td/telegram"
)

// sessionConnection is scoped to one client run. Its update runs inside
// gotd's primary-connection callback, so it does not take the manager lock.
type sessionConnection struct {
	id    string
	state atomic.Uint64
}

func newSessionConnection() *sessionConnection { return &sessionConnection{id: uuid.NewString()} }

func (c *sessionConnection) update(state telegram.ConnectionState) {
	for previous := c.state.Load(); ; previous = c.state.Load() {
		next := (previous &^ 1) + 2
		if state == telegram.ConnectionStateReady {
			next |= 1
		}
		if c.state.CompareAndSwap(previous, next) {
			return
		}
	}
}

func (c *sessionConnection) token() string {
	if c == nil {
		return ""
	}
	state := c.state.Load()
	if state&1 == 0 {
		return ""
	}
	return c.id + ":" + strconv.FormatUint(state, 10)
}
