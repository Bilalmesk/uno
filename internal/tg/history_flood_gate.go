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
	var lastWait *WaitError
	for attempt := 0; attempt < historyFloodAttempts; attempt++ {
		if !m.gate.Wait(func() bool { return ctx.Err() != nil || !current() }) {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errStaleLinkRead
		}
		res, err := readHistoryResponse(ctx, rpc, req, current)
		if err == nil {
			return res, nil
		}
		wait, throttled := historyFloodWait(err)
		if !throttled {
			return nil, err
		}
		if deadline, ok := ctx.Deadline(); ok && wait.D > time.Until(deadline) {
			// A wait longer than the time this read has left is not a pause to
			// take here: report it, so the window can count it down instead of
			// the request sleeping into its own deadline and failing as if
			// Telegram had not answered.
			return nil, wait
		}
		if ctx.Err() != nil || !current() {
			// The view this page belonged to is gone: an account that signed
			// out or a reader who moved on must not put its throttle on the
			// gate the next account then waits behind.
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errStaleLinkRead
		}
		lastWait = wait
		m.gate.Note(wait.D, "history flood wait")
		until, _ := m.gate.Until()
		_ = m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !current() {
		return nil, errStaleLinkRead
	}
	return nil, lastWait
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
