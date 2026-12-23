package tg

import (
	"context"
	"strconv"
	"time"

	"github.com/gotd/td/tg"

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
	// RealID is the id Telegram reported for this send, or 0 until it does.
	// updateMessageID is the only thing that ties a random id to a real one, and
	// it is what makes a removal exact: the copy is dropped by its own id, never
	// by a guess at its text and time.
	RealID int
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
	entry := standIn{PeerKey: peerKey, Text: text, TS: sm.TS, MsgID: id}
	// An id that arrived while the send was open belongs to this stand-in.
	if realID, ok := m.earlyIDs[randomID]; ok {
		entry.RealID = realID
		delete(m.earlyIDs, randomID)
	}
	m.synth[randomID] = entry
	m.synthMu.Unlock()
	_ = m.st.UpsertMessage(sm)
	_ = m.st.TouchPendingDialog(peerKey, sm.TS)
	return sm
}

// onMessageID ties a send to the id Telegram gave it. It is the only exact
// correlation there is: the send's own reply may come back without the message,
// and two sends of the same text a second apart cannot be told apart by their
// text. A stand-in that the reader removed is upgraded to this id, so the copy is
// dropped by its identity rather than by a guess.
func (m *Manager) onMessageID(_ context.Context, _ tg.Entities, u *tg.UpdateMessageID) error {
	if u == nil || u.RandomID == 0 || u.ID <= 0 {
		return nil
	}
	m.synthMu.Lock()
	s, ok := m.synth[u.RandomID]
	if !ok {
		// The id can arrive before the send that owns it: the update comes
		// through the dispatcher while the send's own call is still in flight,
		// and the reply can carry an ID-only message. Keeping it means the
		// stand-in is created already knowing its id instead of losing it.
		m.rememberEarlyIDLocked(u.RandomID, u.ID)
		m.synthMu.Unlock()
		return nil
	}
	s.RealID = u.ID
	m.synth[u.RandomID] = s
	m.synthMu.Unlock()
	if !s.Deleted {
		// An ordinary send: the id is enough, and the copy arriving later
		// removes the stand-in row the usual way.
		return nil
	}
	if _, err := m.st.UpgradeStandInRemoval(s.PeerKey, s.Text, s.TS, u.ID); err != nil {
		return err
	}
	return nil
}

// rememberEarlyIDLocked keeps an id for a random id no stand-in exists for yet.
// Called with synthMu held. The map is cleared when it grows past its bound: an
// id is only useful for a send that is still open, and a send that never
// produced a stand-in leaves nothing to attach it to.
func (m *Manager) rememberEarlyIDLocked(randomID int64, id int) {
	if randomID == 0 || id <= 0 {
		return
	}
	if m.earlyIDs == nil {
		m.earlyIDs = make(map[int64]int)
	}
	if len(m.earlyIDs) >= earlyIDLimit {
		m.earlyIDs = make(map[int64]int)
	}
	m.earlyIDs[randomID] = id
}

// earlyIDLimit bounds the ids kept for sends that have not registered yet.
const earlyIDLimit = 64

// messageIDFromUpdates pulls the id out of a send reply that carried only
// UpdateMessageID, which is the other shape a send can answer with. The message
// itself is not in it, so the id is the only thing worth keeping.
func messageIDFromUpdates(updates tg.UpdatesClass) int {
	u, ok := updates.(*tg.Updates)
	if !ok || u == nil {
		return 0
	}
	for _, item := range u.Updates {
		if id, ok := item.(*tg.UpdateMessageID); ok && id != nil && id.ID > 0 {
			return id.ID
		}
	}
	return 0
}

// matchStandIn reconciles Telegram's copy of a message this machine already put
// on screen, so the chat shows one bubble and not two. It returns the local id it
// removed (0 when there was nothing to remove) and whether the arriving copy has
// to be dropped because the reader removed the message here first.
//
// The drop is decided by the copy's own id. Two sends with the same text a
// second apart are indistinguishable by text, so a removal is never applied on
// that guess: the worst outcome of a missed match is the message coming back,
// which the reader can see, and the worst outcome of a wrong one is a message
// hidden that they never deleted, which they cannot.
//
// A store error is returned rather than guessed at: storing the copy would put a
// deleted message back, and dropping it would throw away a real one.
func (m *Manager) matchStandIn(peerKey, text string, ts int64, realID int) (int, bool, error) {
	m.synthMu.Lock()
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey || s.RealID == 0 || s.RealID != realID {
			continue
		}
		delete(m.synth, randomID)
		m.synthMu.Unlock()
		if s.Deleted {
			// The removal is in the store as well, for the restart that empties
			// this map; consuming it here keeps it from dropping a later copy.
			if _, err := m.st.TakeStandInRemoval(s.PeerKey, realID); err != nil {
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
	// No entry with this id: either a restart emptied the map, or the send was
	// one this run never registered. The store is the only record of a removal
	// then, and it is keyed by the same exact id.
	drop, err := m.st.TakeStandInRemoval(peerKey, realID)
	if err != nil {
		return 0, false, err
	}
	if drop {
		return 0, true, nil
	}
	// Nothing exact: fall back to the text-and-time match only to retire a
	// stand-in row so the chat shows one bubble. It never suppresses the copy -
	// that decision is the id's alone - so a wrong match here costs a duplicate
	// bubble, not a hidden message.
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey || s.Text != text || s.RealID != 0 {
			continue
		}
		if !withinStandInWindow(s.TS, ts) {
			continue
		}
		delete(m.synth, randomID)
		if s.Deleted {
			return 0, false, nil
		}
		if err := m.st.DeleteMessage(s.PeerKey, s.MsgID); err != nil {
			return 0, false, err
		}
		return s.MsgID, false, nil
	}
	return 0, false, nil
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
	text, ts, realID, found := "", int64(0), 0, false
	m.synthMu.Lock()
	for randomID, s := range m.synth {
		if s.MsgID != msgID || s.PeerKey != peerKey {
			continue
		}
		// Not marked deleted yet: the bit says the removal is durable, and a
		// failure below must not leave an entry eligible to suppress the real
		// copy while the reader was told the removal failed.
		text, ts, realID, found = s.Text, s.TS, s.RealID, true
		break
	}
	m.synthMu.Unlock()
	if !found {
		// No entry in this run - the app restarted since the row was written -
		// so the row itself is the only thing that knows what the send was.
		row, err := m.st.GetMessage(peerKey, msgID)
		if err != nil {
			return err
		}
		text, ts = row.Text, row.TS
	}
	// The record carries the exact id when this run knows it, and waits for it
	// otherwise (onMessageID writes it in). A record with no id suppresses
	// nothing: the copy is stored when it arrives, and the message comes back
	// rather than risk hiding one the reader kept.
	if err := m.st.RecordStandInRemoval(peerKey, text, ts, realID); err != nil {
		return err
	}
	if err := m.st.DeleteMessage(peerKey, msgID); err != nil {
		return err
	}
	// Both writes landed: now the entry can say the reader removed it, which is
	// what lets a later id upgrade the record instead of the copy coming back.
	m.synthMu.Lock()
	for randomID, s := range m.synth {
		if s.MsgID != msgID || s.PeerKey != peerKey {
			continue
		}
		s.Deleted = true
		m.synth[randomID] = s
		break
	}
	m.synthMu.Unlock()
	return nil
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
