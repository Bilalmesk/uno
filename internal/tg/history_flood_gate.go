package tg

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// historyFloodAttempts bounds how many times one page is asked for while
// Telegram is throttling it. A wait that outlives the budget is still a wait,
// not a failure, and the caller reports it as one.
const historyFloodAttempts = 3

// historyRead reads one history page through the shared flood gate.
//
// A throttle used to end the page: the reader got cached rows and the window
// said the refresh had failed, which is what "error loading" was. Telegram is
// asking for a pause, not reporting a fault, so the wait is put on the gate
// every other request in the app shares, the gate is persisted so a relaunch
// honours it, and the same page is asked for again when it opens.
func (m *Manager) historyRead(ctx context.Context, rpc historyReadRPC, req *tg.MessagesGetHistoryRequest,
	current func() bool,
) (tg.MessagesMessagesClass, error) {
	return m.historyReadCall(ctx, func(c context.Context) (tg.MessagesMessagesClass, error) {
		return readHistoryResponse(c, rpc, req, current)
	}, current)
}

// historyReadCall is the same gate in front of any history call. A forum topic
// is read with a different request - messages.getReplies carries the topic root
// where getHistory carries an offset on the chat - and it meets the same
// throttle, so it goes through the same gate rather than beside it.
func (m *Manager) historyReadCall(ctx context.Context, call func(context.Context) (tg.MessagesMessagesClass, error),
	current func() bool,
) (tg.MessagesMessagesClass, error) {
	scope := m.vaultScope() // account epoch, shared with the account-wipe barrier
	var lastWait *WaitError
	for attempt := 0; attempt < historyFloodAttempts; attempt++ {
		// A pause from a different reader must also be reported promptly if
		// it extends beyond this request's deadline. No extra RPC is made.
		until, _ := m.gate.Until()
		if deadline, ok := ctx.Deadline(); ok && until.After(deadline) {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if !current() || !m.vaultScopeCurrent(scope) {
				return nil, errStaleLinkRead
			}
			return nil, &WaitError{D: time.Until(until)}
		}
		if !m.gate.Wait(func() bool { return ctx.Err() != nil || !current() }) {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errStaleLinkRead
		}
		res, err := call(ctx)
		if err == nil {
			return res, nil
		}
		wait, throttled := historyFloodWait(err)
		if !throttled {
			return nil, err
		}
		// Even when the wait exceeds this read's budget, it belongs to the
		// account. Commit the pause before returning it, so a second reader
		// or a relaunch cannot immediately hit Telegram again.
		until, err = m.noteHistoryFlood(ctx, current, scope, wait.D)
		if err != nil {
			return nil, err
		}
		lastWait = wait
		if deadline, ok := ctx.Deadline(); ok && until.After(deadline) {
			return nil, &WaitError{D: time.Until(until)}
		}
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !current() {
		return nil, errStaleLinkRead
	}
	return nil, lastWait
}

// noteHistoryFlood uses the same account epoch/commit barrier as the Vault
// scanner: logout drains an admitted short write before wiping its store.
// Check the live view first, then recheck account identity while noting the
// in-memory pause under the manager lock. Do not hold that lock over SQLite.
func (m *Manager) noteHistoryFlood(ctx context.Context, current func() bool, scope vaultScanScope, delay time.Duration) (time.Time, error) {
	var until time.Time
	err := m.vaultScanCommit(scope, func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !current() {
			return errStaleLinkRead
		}
		m.mu.Lock()
		if ctx.Err() != nil || m.vaultScanEpoch != scope.epoch || m.self != scope.self ||
			m.state != scope.state || m.logoutCleanup != 0 || (m.runContext != nil && m.runContext.Err() != nil) {
			m.mu.Unlock()
			if err := ctx.Err(); err != nil {
				return err
			}
			return errStaleLinkRead
		}
		m.gate.Note(delay, "history flood wait")
		until, _ = m.gate.Until()
		m.mu.Unlock()
		_ = m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
		return nil
	})
	if errors.Is(err, ErrVaultScanRetired) {
		return time.Time{}, errStaleLinkRead
	}
	return until, err
}

// historyFloodWait reports a throttle and how long it asked for, in either of
// the two shapes it arrives: the typed wait this package raises, and Telegram's
// own FLOOD_WAIT error.
func historyFloodWait(err error) (*WaitError, bool) {
	var explained *WaitError
	if errors.As(err, &explained) {
		return explained, true
	}
	if d, ok := tgerr.AsFloodWait(err); ok {
		return &WaitError{D: d}, true
	}
	return nil, false
}
