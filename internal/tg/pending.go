package tg

import (
	"strconv"
	"time"

	"uno/internal/diag"
	"uno/internal/store"
)

// standInRemovalKeep is how long a recorded removal is kept. Telegram's copy of
// a message arrives within seconds; a month is long past any delivery, and the
// record costs a row until then.
const standInRemovalKeep = 30 * 24 * time.Hour

// synthBase marks a message this machine wrote before Telegram gave it an id.
// Real message ids are many orders of magnitude below it, so a stand-in still
// sorts as the newest message in the chat.
const synthBase = 1_000_000_000_000

// standIn is one local message kept on screen until Telegram's own copy
// arrives. gotd does not carry random_id back on a server message, so the copy
// is matched by chat, text and time.
type standIn struct {
	PeerKey string
	Text    string
	TS      int64
	MsgID   int
	// Deleted marks a stand-in the reader removed here before Telegram's copy
	// arrived. The entry stays for exactly that reason: the copy has to be
	// recognised and dropped rather than stored, or the message the reader
	// deleted comes back seconds later. The same removal is kept in the store,
	// because a restart empties this map.
	Deleted bool
}

// standInMessage keeps a message on screen when Telegram accepted it but the
// reply to the send did not carry it back. The message is delivered; telling
// the user to reopen the chat would be asking them to work around our bug.
func (m *Manager) standInMessage(peerKey string, randomID int64, text, mediaKind, mediaJSON string, replyTo int) store.Message {
	id := synthBase + int(randomID%1_000_000_000)
	sm := store.Message{
		PeerKey:   peerKey,
		MsgID:     id,
		SenderKey: m.selfSenderKey(),
		TS:        time.Now().Unix(),
		Text:      text,
		Out:       true,
		ReplyTo:   replyTo,
		MediaKind: mediaKind,
		MediaJSON: mediaJSON,
	}
	m.synthMu.Lock()
	if m.synth == nil {
		m.synth = map[int64]standIn{}
	}
	m.synth[randomID] = standIn{PeerKey: peerKey, Text: text, TS: sm.TS, MsgID: id}
	m.synthMu.Unlock()
	_ = m.st.UpsertMessage(sm)
	_ = m.st.TouchPendingDialog(peerKey, sm.TS)
	return sm
}

// matchStandIn reconciles Telegram's copy of a message this machine already put
// on screen, so the chat shows one bubble and not two. It returns the local id it
// removed (0 when there was nothing to remove) and whether the arriving copy has
// to be dropped because the reader removed the message here first.
//
// A store error is returned rather than guessed at: storing the copy would put a
// deleted message back, and dropping it would throw away a real one.
func (m *Manager) matchStandIn(peerKey, text string, ts int64) (int, bool, error) {
	m.synthMu.Lock()
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey || s.Text != text {
			continue
		}
		// A file send carries a caption that may be empty; time alone is
		// enough when both are empty.
		if !withinStandInWindow(s.TS, ts) {
			continue
		}
		delete(m.synth, randomID)
		m.synthMu.Unlock()
		if s.Deleted {
			// The removal is in the store as well, for the restart that empties
			// this map; consuming it here keeps it from dropping a later message
			// that happens to carry the same text.
			if _, err := m.st.TakeStandInRemoval(s.PeerKey, s.Text, s.TS); err != nil {
				return 0, false, err
			}
			return 0, true, nil
		}
		if err := m.st.DeleteMessage(s.PeerKey, s.MsgID); err != nil {
			return 0, false, err
		}
		return s.MsgID, false, nil
	}
	m.synthMu.Unlock()
	// Nothing in the map: a restart emptied it, so the store is the only record
	// that the reader removed this message here.
	drop, err := m.st.TakeStandInRemoval(peerKey, text, ts)
	if err != nil {
		return 0, false, err
	}
	return 0, drop, nil
}

// withinStandInWindow reports whether Telegram's stamp and the stand-in's own
// clock are close enough to be the same message. A copy with no stamp matches on
// the text alone.
func withinStandInWindow(local, telegram int64) bool {
	if telegram == 0 {
		return true
	}
	return local-telegram < 300 && telegram-local < 300
}

// removeStandInHere removes a stand-in from this device and records that the
// reader removed it, so Telegram's copy is dropped when it arrives instead of
// putting the message back. The record is written before the row is deleted: a
// crash between the two leaves a row that can still be removed, not a copy that
// comes back.
func (m *Manager) removeStandInHere(peerKey string, msgID int) error {
	text, ts, found := "", int64(0), false
	m.synthMu.Lock()
	for randomID, s := range m.synth {
		if s.MsgID != msgID || s.PeerKey != peerKey {
			continue
		}
		s.Deleted = true
		m.synth[randomID] = s
		text, ts, found = s.Text, s.TS, true
		break
	}
	m.synthMu.Unlock()
	if !found {
		// No entry in this run - the app restarted since the row was written -
		// so the row itself is the only thing that knows what to recognise the
		// copy by.
		row, err := m.st.GetMessage(peerKey, msgID)
		if err != nil {
			return err
		}
		text, ts = row.Text, row.TS
	}
	if err := m.st.RecordStandInRemoval(peerKey, text, ts); err != nil {
		return err
	}
	return m.st.DeleteMessage(peerKey, msgID)
}

// purgeStandIns drops what a previous run left behind: a message written here
// before Telegram gave it an id is matched to Telegram's copy by a map in memory,
// and a restart empties that map. The row could then never be matched, so the
// chat showed the message twice and the copy could not be deleted - its id is
// not one Telegram knows. The real copy is the one that counts.
func (m *Manager) purgeStandIns() {
	if m.st == nil {
		return
	}
	// A removal recorded here outlives the row and the map, which is the point:
	// it is what drops Telegram's copy after the restart that empties the map.
	// Records old enough that no copy is still coming are dropped here so they
	// do not accumulate.
	if err := m.st.PruneStandInRemovals(time.Now().Add(-standInRemovalKeep).Unix()); err != nil {
		diag.LogError("uno: could not clear the old stand-in removals", err)
	}
	left, err := m.st.PurgeStandIns(synthBase)
	if err != nil {
		diag.LogError("uno: could not clear the messages left mid-send", err)
		return
	}
	for peerKey, ids := range left {
		m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": peerKey, "ids": ids}})
	}
}

func (m *Manager) selfSenderKey() string {
	self := m.self
	if self == nil || self.ID == 0 {
		return ""
	}
	return "user:" + strconv.FormatInt(self.ID, 10)
}
