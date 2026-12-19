package store

import (
	"database/sql"
	"encoding/json"
	"errors"
)

// ChatFolder is a read-only snapshot of a Telegram dialog filter. Peer keys,
// unlike raw Telegram inputs, don't contain the private access hashes.
type ChatFolder struct {
	ID              int      `json:"id"`
	Title           string   `json:"title,omitempty"`
	Emoticon        string   `json:"emoticon,omitempty"`
	Contacts        bool     `json:"contacts,omitempty"`
	NonContacts     bool     `json:"non_contacts,omitempty"`
	Groups          bool     `json:"groups,omitempty"`
	Broadcasts      bool     `json:"broadcasts,omitempty"`
	Bots            bool     `json:"bots,omitempty"`
	ExcludeMuted    bool     `json:"exclude_muted,omitempty"`
	ExcludeRead     bool     `json:"exclude_read,omitempty"`
	ExcludeArchived bool     `json:"exclude_archived,omitempty"`
	Pinned          []string `json:"pinned,omitempty"`
	Include         []string `json:"include,omitempty"`
	Exclude         []string `json:"exclude,omitempty"`
}

// ChatFolders retains the account's order and any notification defaults used
// by filters that hide muted chats.
type ChatFolders struct {
	Filters     []ChatFolder     `json:"filters"`
	MuteDefault map[string]int64 `json:"mute_default,omitempty"`
}

func (s *Store) ChatFolders() (ChatFolders, error) {
	var raw []byte
	err := s.db.QueryRow(`SELECT snapshot FROM chat_folders WHERE id = 1`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatFolders{Filters: []ChatFolder{}}, nil
	}
	if err != nil {
		return ChatFolders{}, err
	}
	var folders ChatFolders
	err = json.Unmarshal(raw, &folders)
	return folders, err
}

func (s *Store) ReplaceChatFolders(folders ChatFolders) error {
	raw, err := json.Marshal(folders)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO chat_folders (id, snapshot) VALUES (1, ?)
ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot`, raw)
	return err
}

func (s *Store) SetDialogMute(peerKey string, until *int64) error {
	_, err := s.db.Exec(`UPDATE dialogs SET mute_until = ? WHERE peer_key = ?`, until, peerKey)
	return err
}

func (s *Store) SetDialogArchive(peerKey string, folder int) error {
	_, err := s.db.Exec(`UPDATE dialogs SET folder = ? WHERE peer_key = ?`, folder, peerKey)
	return err
}

func (s *Store) SetDialogUnreadMark(peerKey string, unread bool) error {
	_, err := s.db.Exec(`UPDATE dialogs SET unread_mark = ? WHERE peer_key = ?`, boolInt(unread), peerKey)
	return err
}

func (s *Store) SetDialogReadInbox(peerKey string, maxID, remaining int) error {
	// A confirmed read cursor is at least as far as any provisional viewport
	// progress already made: keep the provisional floor from trailing it.
	_, err := s.db.Exec(`UPDATE dialogs SET read_inbox = ?, unread = ?,
 read_provisional = MAX(read_provisional, ?) WHERE peer_key = ? AND read_inbox <= ?`, maxID, remaining, maxID, peerKey, maxID)
	return err
}
