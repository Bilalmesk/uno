package tg

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/gotd/td/telegram/updates"

	"uno/internal/store"
)

// The update state is what makes a catch-up a catch-up. Telegram numbers every
// update per message box: one sequence for private chats and basic groups, and
// one per channel and supergroup. Without the counter a client cannot tell a
// missing update from the next one, so anything that happened while it was
// disconnected is simply never asked for.
//
// The arithmetic, the gap handling and the difference calls are gotd's
// updates.Manager, which is where they belong: it is the part with the subtle
// rules. What Uno has to supply is somewhere to keep the numbers, and that is
// this file. They live in the store's kv table, which already exists, so this
// is a row rather than a schema change.

// kvUpdatesState keeps the update state in the store, so a restart resumes
// from the last applied update instead of from scratch.
type kvUpdatesState struct{ st *store.Store }

func stateKey(userID int64) string { return "updates:" + strconv.FormatInt(userID, 10) + ":state" }
func channelsKey(userID int64) string {
	return "updates:" + strconv.FormatInt(userID, 10) + ":channels"
}

// GetState reads the common box state. found is false on a first run, which is
// how the manager knows it must fetch the state from the server.
func (k kvUpdatesState) GetState(_ context.Context, userID int64) (updates.State, bool, error) {
	raw, ok := k.st.GetKV(stateKey(userID))
	if !ok || raw == "" {
		return updates.State{}, false, nil
	}
	var s updates.State
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		// A corrupt row is not a reason to refuse to start: drop it and let the
		// manager fetch a fresh state, which is the same path as a first run.
		return updates.State{}, false, nil
	}
	return s, true, nil
}

// SetState writes the whole common box state, which is what a difference call
// returns.
func (k kvUpdatesState) SetState(_ context.Context, userID int64, s updates.State) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return k.st.PutKV(stateKey(userID), string(raw))
}

// readState is the read-modify-write the single-field setters share.
func (k kvUpdatesState) readState(userID int64) updates.State {
	raw, ok := k.st.GetKV(stateKey(userID))
	if !ok || raw == "" {
		return updates.State{}
	}
	var s updates.State
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		return updates.State{}
	}
	return s
}

func (k kvUpdatesState) writeState(userID int64, s updates.State) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return k.st.PutKV(stateKey(userID), string(raw))
}

func (k kvUpdatesState) SetPts(_ context.Context, userID int64, pts int) error {
	s := k.readState(userID)
	s.Pts = pts
	return k.writeState(userID, s)
}

func (k kvUpdatesState) SetQts(_ context.Context, userID int64, qts int) error {
	s := k.readState(userID)
	s.Qts = qts
	return k.writeState(userID, s)
}

func (k kvUpdatesState) SetDate(_ context.Context, userID int64, date int) error {
	s := k.readState(userID)
	s.Date = date
	return k.writeState(userID, s)
}

func (k kvUpdatesState) SetSeq(_ context.Context, userID int64, seq int) error {
	s := k.readState(userID)
	s.Seq = seq
	return k.writeState(userID, s)
}

func (k kvUpdatesState) SetDateSeq(_ context.Context, userID int64, date, seq int) error {
	s := k.readState(userID)
	s.Date, s.Seq = date, seq
	return k.writeState(userID, s)
}

// channelPts is the map of channel id to its own counter. Each channel has its
// own sequence, and one shared number would corrupt the common box.
func (k kvUpdatesState) channelPts(userID int64) map[string]int {
	raw, ok := k.st.GetKV(channelsKey(userID))
	if !ok || raw == "" {
		return map[string]int{}
	}
	out := map[string]int{}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return map[string]int{}
	}
	return out
}

func (k kvUpdatesState) writeChannelPts(userID int64, m map[string]int) error {
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return k.st.PutKV(channelsKey(userID), string(raw))
}

func (k kvUpdatesState) GetChannelPts(_ context.Context, userID, channelID int64) (int, bool, error) {
	pts, ok := k.channelPts(userID)[strconv.FormatInt(channelID, 10)]
	return pts, ok, nil
}

func (k kvUpdatesState) SetChannelPts(_ context.Context, userID, channelID int64, pts int) error {
	m := k.channelPts(userID)
	m[strconv.FormatInt(channelID, 10)] = pts
	return k.writeChannelPts(userID, m)
}

// ForEachChannels hands every tracked channel back, which is how the manager
// resumes them after a restart.
func (k kvUpdatesState) ForEachChannels(ctx context.Context, userID int64, f func(context.Context, int64, int) error) error {
	for id, pts := range k.channelPts(userID) {
		channelID, err := strconv.ParseInt(id, 10, 64)
		if err != nil {
			continue
		}
		if err := f(ctx, channelID, pts); err != nil {
			return fmt.Errorf("channel %d: %w", channelID, err)
		}
	}
	return nil
}
