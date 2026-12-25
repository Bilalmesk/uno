package tg

import (
	"context"
	"math/rand"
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
	if realID := m.earlyIDs[randomID]; realID > 0 {
		entry.RealID = realID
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
	defer m.synthMu.Unlock()
	s, ok := m.synth[u.RandomID]
	if !ok {
		// The id can arrive before the send that owns it: the update comes
		// through the dispatcher while the send's own call is still in flight,
		// and the reply can carry an ID-only message. Keeping it means the
		// stand-in is created already knowing its id instead of losing it.
		m.rememberEarlyIDLocked(u.RandomID, u.ID)
		return nil
	}
	if s.Deleted {
		// Keep the exact-ID upgrade serialized with matching and local deletion.
		// Do not publish a new ID in memory if the durable upgrade failed.
		if _, err := m.st.UpgradeStandInRemoval(s.PeerKey, s.Text, s.TS, u.ID); err != nil {
			return err
		}
	}
	s.RealID = u.ID
	m.synth[u.RandomID] = s
	return nil
}

// reserveSendID registers a local send before its RPC can emit an ID update.
// Only in-flight sends occupy earlyIDs; unrelated updates cannot evict them.
// Zero denotes no mapping yet, and -1 denotes contradictory early mappings.
func (m *Manager) reserveSendID(randomID int64) bool {
	if randomID == 0 {
		return false
	}
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	if _, ok := m.earlyIDs[randomID]; ok {
		return false
	}
	if _, ok := m.synth[randomID]; ok {
		return false
	}
	if m.earlyIDs == nil {
		m.earlyIDs = make(map[int64]int)
	}
	m.earlyIDs[randomID] = 0
	return true
}

func (m *Manager) beginStandInSend() int64 {
	for {
		id := rand.Int63()
		if m.reserveSendID(id) {
			return id
		}
	}
}

// Every local send defers this, including message-bearing replies and errors.
func (m *Manager) endStandInSend(randomID int64) {
	m.synthMu.Lock()
	delete(m.earlyIDs, randomID)
	m.synthMu.Unlock()
}

// rememberEarlyIDLocked accepts an update only for a registered local send.
// Contradictory early mappings must not authorize an exact-ID removal.
func (m *Manager) rememberEarlyIDLocked(randomID int64, id int) {
	if randomID == 0 || id <= 0 {
		return
	}
	previous, active := m.earlyIDs[randomID]
	if !active || previous < 0 {
		return
	}
	if previous != 0 && previous != id {
		m.earlyIDs[randomID] = -1
		return
	}
	m.earlyIDs[randomID] = id
}

// messageIDFromUpdates pulls the id out of a send reply that carried only
// UpdateMessageID, which is the other shape a send can answer with. The message
// itself is not in it, so the id is the only thing worth keeping.
func messageIDFromUpdates(updates tg.UpdatesClass, randomID int64) int {
	id, _ := sendReplyID(updates, randomID)
	return id
}

func sendReplyID(updates tg.UpdatesClass, randomID int64) (int, bool) {
	if randomID == 0 {
		return 0, false
	}
	var items []tg.UpdateClass
	switch u := updates.(type) {
	case *tg.Updates:
		if u != nil {
			items = u.Updates
		}
	case *tg.UpdatesCombined:
		if u != nil {
			items = u.Updates
		}
	}
	// A response can contain other sends' updates. Only Telegram's exact
	// random-id mapping for this request can authorize a future removal.
	// Contradictory mappings are not a usable identity.
	realID := 0
	for _, item := range items {
		id, ok := item.(*tg.UpdateMessageID)
		if !ok || id == nil || id.RandomID != randomID || id.ID <= 0 {
			continue
		}
		if realID != 0 && realID != id.ID {
			return 0, true
		}
		realID = id.ID
	}
	return realID, false
}

// rememberSendReplyID is shared by text and media sends, including ID-only
// replies. It never associates another request's random id with this send.
func (m *Manager) rememberSendReplyID(updates tg.UpdatesClass, randomID int64) {
	id, conflicting := sendReplyID(updates, randomID)
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	if conflicting {
		if _, active := m.earlyIDs[randomID]; active {
			m.earlyIDs[randomID] = -1
		}
		return
	}
	m.rememberEarlyIDLocked(randomID, id)
}

// messageForSendReply selects a message only when the request's actual random
// ID was correlated to its real ID and its peer also matches. An envelope can
// carry unrelated messages, even outgoing ones for the same peer. If there is
// no exact match, leave the accepted send as a stand-in until its own copy
// arrives instead of rebinding another message to the intended destination.
func (m *Manager) messageForSendReply(updates tg.UpdatesClass, randomID int64, peerKey string) *tg.Message {
	m.rememberSendReplyID(updates, randomID)
	m.synthMu.Lock()
	id := m.earlyIDs[randomID]
	m.synthMu.Unlock()
	if id <= 0 {
		return nil
	}
	var items []tg.UpdateClass
	switch u := updates.(type) {
	case *tg.Updates:
		if u != nil {
			items = u.Updates
		}
	case *tg.UpdatesCombined:
		if u != nil {
			items = u.Updates
		}
	}
	for _, item := range items {
		var row tg.MessageClass
		switch u := item.(type) {
		case *tg.UpdateNewMessage:
			if u != nil {
				row = u.Message
			}
		case *tg.UpdateNewChannelMessage:
			if u != nil {
				row = u.Message
			}
		}
		msg, ok := row.(*tg.Message)
		if !ok || msg == nil || msg.ID != id {
			continue
		}
		// Decoded peers are concrete, but an absent/typed-nil peer must not
		// panic or be treated as belonging to the intended destination.
		switch peer := msg.PeerID.(type) {
		case *tg.PeerUser:
			if peer == nil {
				continue
			}
		case *tg.PeerChat:
			if peer == nil {
				continue
			}
		case *tg.PeerChannel:
			if peer == nil {
				continue
			}
		default:
			continue
		}
		if actual, ok := PeerKey(msg.PeerID); ok && actual == peerKey {
			return msg
		}
	}
	return nil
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
	defer m.synthMu.Unlock()
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey || s.RealID == 0 || s.RealID != realID {
			continue
		}
		if s.Deleted {
			// The removal is left for the caller to spend once it has committed
			// what it did with this copy; see finishStandInDrop.
			return 0, true, nil
		}
		if err := m.st.DeleteMessage(s.PeerKey, s.MsgID); err != nil {
			return 0, false, err
		}
		delete(m.synth, randomID)
		return s.MsgID, false, nil
	}
	// No entry with this id: either a restart emptied the map, or the send was
	// one this run never registered. The store is the only record of a removal
	// then, and it is keyed by the same exact id.
	drop, err := m.st.HasStandInRemoval(peerKey, realID)
	if err != nil {
		return 0, false, err
	}
	if drop {
		// The record is read, not spent: the caller spends it with
		// finishStandInDrop once it has committed what it did with the copy. A
		// record spent here would be gone before the write it guards, so a
		// failed write would leave the next copy to land as an ordinary message.
		return 0, true, nil
	}
	// Nothing exact: fall back to the text-and-time match only to retire a
	// stand-in row so the chat shows one bubble. It never suppresses the copy -
	// that decision is the id's alone - so a wrong match here costs a duplicate
	// bubble, not a hidden message.
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey || s.Text != text || s.RealID != 0 {
			continue
		}
		if !withinStandInWindow(s.TS, ts) {
			continue
		}
		if s.Deleted {
			delete(m.synth, randomID)
			return 0, false, nil
		}
		if err := m.st.DeleteMessage(s.PeerKey, s.MsgID); err != nil {
			return 0, false, err
		}
		delete(m.synth, randomID)
		return s.MsgID, false, nil
	}
	return 0, false, nil
}

// finishStandInDrop spends the removal a dropped copy matched, after the caller
// has committed what it did with that copy. Until this runs the removal
// survives, so a copy whose store write failed matches again on the next
// delivery and is kept, rather than arriving as an ordinary visible message.
func (m *Manager) finishStandInDrop(peerKey string, realID int) error {
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	for randomID, s := range m.synth {
		if s.PeerKey == peerKey && s.Deleted && s.RealID == realID {
			delete(m.synth, randomID)
		}
	}
	_, err := m.st.TakeStandInRemoval(peerKey, realID)
	return err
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

// removeStandInHere commits the removal marker and local row deletion
// atomically; hold synthMu across the short local transaction so an exact ID
// update or arriving copy cannot interleave with a half-completed removal.
func (m *Manager) removeStandInHere(peerKey string, msgID int) error {
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	for randomID, s := range m.synth {
		if s.MsgID != msgID || s.PeerKey != peerKey {
			continue
		}
		if err := m.st.RemoveStandInHere(peerKey, s.Text, s.TS, msgID, s.RealID); err != nil {
			return err
		}
		s.Deleted = true
		m.synth[randomID] = s
		return nil
	}
	// A previous run left the row without an in-memory ID. The record may
	// suppress nothing unless the exact ID is known.
	row, err := m.st.GetMessage(peerKey, msgID)
	if err != nil {
		return err
	}
	return m.st.RemoveStandInHere(peerKey, row.Text, row.TS, msgID, 0)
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
