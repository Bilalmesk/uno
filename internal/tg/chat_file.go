package tg

import (
	"encoding/json"
	"uno/internal/store"
)

const ChatDocument = "chat-document"

func ChatFile(st *store.Store, peer string, id int) (MediaInfo, error) {
	m, err := st.GetMessage(peer, id)
	if err != nil {
		return MediaInfo{}, err
	}
	var info MediaInfo
	if m.Deleted || m.TTL != 0 || m.Noforwards == store.ProtectionProtected || m.MediaKind != "file" ||
		json.Unmarshal([]byte(m.MediaJSON), &info) != nil || info.DocID <= 0 || info.Size <= 0 {
		return MediaInfo{}, errVaultSourceUnavailable
	}
	return info, nil
}
