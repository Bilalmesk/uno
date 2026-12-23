package tg

import (
	"strconv"
	"time"

	"uno/internal/diag"
	"uno/internal/store"
)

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

// matchStandIn drops the local copy once the real message arrives, so the chat
// shows one bubble, not two. It returns the local id it removed, or 0.
func (m *Manager) matchStandIn(peerKey, text string, ts int64) int {
	m.synthMu.Lock()
	defer m.synthMu.Unlock()
	for randomID, s := range m.synth {
		if s.PeerKey != peerKey {
			continue
		}
		sameText := s.Text == text
		// A file send carries a caption that may be empty; time alone is
		// enough when both are empty.
		if sameText && (ts == 0 || s.TS-ts < 300) && (ts == 0 || ts-s.TS < 300) {
			delete(m.synth, randomID)
			_ = m.st.DeleteMessage(s.PeerKey, s.MsgID)
			return s.MsgID
		}
	}
	return 0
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
