package tg

import (
	"context"
	"encoding/json"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Keeping what the other side deletes.
//
// Telegram's API terms, section 1.4 (core.telegram.org/api/terms), forbid
// interfering with basic functionality, and they name one of these two cases
// directly: "preventing self-destructing content from disappearing". So the two
// are treated differently on purpose.
//
//   - A message the sender deleted normally is kept, marked as deleted, with its
//     text and any downloaded media. The row stays and the interface says it was
//     deleted. This is local: nothing is sent to Telegram.
//   - A message with a self-destruct timer is never kept. The timer is the other
//     person's choice, the terms name defeating it, and the store deletes the row
//     whatever this switch says. See Store.MarkDeleted.
//
// An edit the server replaced is kept as the "superseded" version: the text the
// message had before the last edit stays on the row and can be shown.
const keepKey = store.KeepKey

// KeepSettings is what the two switches are set to.
type KeepSettings struct {
	KeepDeleted bool `json:"keep_deleted"`
	KeepEdits   bool `json:"keep_edits"`
}

// Keep returns the current switches, all off when nothing is stored.
func (m *Manager) Keep() KeepSettings {
	var k KeepSettings
	if m.st == nil {
		return k
	}
	if raw, ok := m.st.GetKV(keepKey); ok && raw != "" {
		if err := json.Unmarshal([]byte(raw), &k); err != nil {
			return KeepSettings{}
		}
	}
	return k
}

// SetKeep stores the switches.
func (m *Manager) SetKeep(ctx context.Context, k KeepSettings) error {
	raw, err := json.Marshal(k)
	if err != nil {
		return err
	}
	// The switch and the purge go together, and both are retried: a click that
	// comes back "database is locked" while an edit is in flight leaves the
	// person not knowing whether their history is still being kept. Turning it
	// off must land.
	var err2 error
	for attempt := 1; attempt <= 6; attempt++ {
		if err2 = m.st.PutKV(keepKey, string(raw)); err2 == nil {
			if k.KeepEdits {
				break
			}
			// A retention setting that is turned off must not leave the older
			// wording at rest, in either column, and it must not be rebuilt later
			// from anything else: what is dropped is gone.
			if err2 = m.st.PurgeEditHistory(); err2 == nil {
				break
			}
		}
		if !store.IsBusy(err2) {
			return err2
		}
		if attempt < 6 {
			time.Sleep(time.Duration(attempt) * 50 * time.Millisecond)
		}
	}
	if err2 != nil {
		return err2
	}
	m.hub.Publish(Event{Type: "keep", Data: k})
	return nil
}

// ttlOf returns the self-destruct timer Telegram attached to a message's media,
// in seconds, or 0 for an ordinary message.
func ttlOf(media tg.MessageMediaClass) int {
	switch v := media.(type) {
	case *tg.MessageMediaPhoto:
		if v == nil {
			return 0
		}
		return v.TTLSeconds
	case *tg.MessageMediaDocument:
		if v == nil {
			return 0
		}
		return v.TTLSeconds
	}
	return 0
}
