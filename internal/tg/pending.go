package tg

import (
	"strconv"
	"time"

	"uno/internal/store"
)

// synthBase marks a message this machine wrote before Telegram gave it an id.
// Real message ids are many orders of magnitude below it, so a stand-in still
// sorts as the newest message in the chat.
const synthBase = 1_000_000_000_000

// standIn keeps a message on screen when Telegram accepted it but the reply to
// the send did not carry it back. The message is delivered; telling the user to
// reopen the chat would be asking them to work around our bug.
func (m *Manager) standIn(peerKey string, randomID int64, text, mediaKind, mediaJSON string, replyTo int) store.Message {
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
		m.synth = map[int64]int{}
	}
	m.synth[randomID] = id
	m.synthMu.Unlock()
	_ = m.st.UpsertMessage(sm)
	_ = m.st.TouchDialog(peerKey, id, sm.TS, 0)
	return sm
}

// replaceStandIn drops the local copy once the real message arrives with the
// same random id, so the chat shows one bubble, not two.
func (m *Manager) replaceStandIn(randomID int64) int {
	if randomID == 0 {
		return 0
	}
	m.synthMu.Lock()
	id, ok := m.synth[randomID]
	if ok {
		delete(m.synth, randomID)
	}
	m.synthMu.Unlock()
	if !ok {
		return 0
	}
	_ = m.st.DeleteMessage(id)
	return id
}

func (m *Manager) selfSenderKey() string {
	self := m.self
	if self == nil || self.ID == 0 {
		return ""
	}
	return "user:" + strconv.FormatInt(self.ID, 10)
}
