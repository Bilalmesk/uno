package store

import (
	"database/sql"
	"encoding/json"
	"errors"
)

const insertServiceRow = `
INSERT INTO messages (peer_key, msg_id, sender_key, ts, text, media_kind, media_json, entities, out, reply_to, edit_ts, reactions, ttl, inline_buttons, auto_delete)
SELECT ?, ?, ?, ?, '', ?, ?, '', ?, 0, 0, '', 0, '', 0
WHERE NOT EXISTS (SELECT 1 FROM hidden_timed_services WHERE peer_key = ? AND msg_id = ?)
ON CONFLICT(peer_key, msg_id) DO NOTHING`

// InsertServiceMessage sends live service messages through the same writer as
// history and dialog refills. Service rows never write text or touch the index.
func (s *Store) InsertServiceMessage(m Message) (ServiceChange, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	change, err := s.insertServiceMessage(m)
	if err == nil {
		s.retireReplyKeyboardReadsLocked(m.PeerKey)
	}
	return change, err
}

// ServiceChange describes what actually changed, so replays cannot notify
// again and enrichment goes to the UI as a same-message update.
type ServiceChange int

const (
	ServiceUnchanged ServiceChange = iota
	ServiceInserted
	ServiceEnriched
	ServiceHidden
)

type cachedCallFacts struct {
	Name      string `json:"name"`
	Direction string `json:"call_direction"`
	Reason    string `json:"call_reason"`
	Duration  int    `json:"duration"`
	Video     bool   `json:"video"`
}

func (c cachedCallFacts) isCall() bool {
	return c.Name == "callstarted" || c.Name == "callended"
}

func (c cachedCallFacts) enriches(old cachedCallFacts) bool {
	// A history page and a live update can arrive in either order. Neither
	// a generic old call card nor the first, incomplete report of a call
	// may roll back any of its known facts. Older clients guessed a refusal
	// or cancellation from a normal hangup; a real hangup can correct that.
	legacyHangup := c.Reason == "ended" && (old.Reason == "declined" || old.Reason == "cancelled")
	if !old.isCall() || (old.Name == "callended" && c.Name != "callended") ||
		(old.Direction != "" && old.Direction != c.Direction) ||
		(old.Reason != "" && old.Reason != c.Reason && !legacyHangup) ||
		old.Duration > c.Duration || (old.Video && !c.Video) {
		return false
	}
	return c != old
}

// insertServiceMessage is called with refillMu held. Ordinary service cards
// are insert-only. Ignore conflicts with real text, non-call service cards,
// or deleted rows; only a richer payload for the same call may replace facts.
func (s *Store) insertServiceMessage(m Message) (ServiceChange, error) {
	if m.AutoDelete {
		return s.hideTimedService(m)
	}
	args := []any{m.PeerKey, m.MsgID, m.SenderKey, m.TS, m.MediaKind, m.MediaJSON, boolInt(m.Out), m.PeerKey, m.MsgID}
	var next cachedCallFacts
	if m.MediaKind != "service" || json.Unmarshal([]byte(m.MediaJSON), &next) != nil ||
		!next.isCall() || (next.Direction != "in" && next.Direction != "out") {
		result, err := s.db.Exec(insertServiceRow, args...)
		if err != nil {
			return ServiceUnchanged, err
		}
		return serviceInsertChange(result)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return ServiceUnchanged, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(insertServiceRow, args...)
	if err != nil {
		return ServiceUnchanged, err
	}
	change, err := serviceInsertChange(result)
	if err != nil {
		return ServiceUnchanged, err
	}
	if change == ServiceUnchanged {
		var current string
		err = tx.QueryRow(`SELECT media_json FROM messages
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'service' AND text = '' AND deleted = 0`, m.PeerKey, m.MsgID).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return ServiceUnchanged, err
		}
		var old cachedCallFacts
		if err == nil && json.Unmarshal([]byte(current), &old) == nil && next.enriches(old) {
			if _, err := tx.Exec(`UPDATE messages SET media_json = ? WHERE peer_key = ? AND msg_id = ?`,
				m.MediaJSON, m.PeerKey, m.MsgID); err != nil {
				return ServiceUnchanged, err
			}
			change = ServiceEnriched
		}
	}
	if err := tx.Commit(); err != nil {
		return ServiceUnchanged, err
	}
	return change, nil
}

func serviceInsertChange(result sql.Result) (ServiceChange, error) {
	inserted, err := result.RowsAffected()
	if err != nil || inserted == 0 {
		return ServiceUnchanged, err
	}
	return ServiceInserted, nil
}

// hideTimedService refuses to cache service actions that must expire locally.
// Record only the exact message key, and remove any service copy already
// cached without its timer. A duplicate sent without the optional timer cannot
// recreate it, even after restarting. Never delete a regular message here.
func (s *Store) hideTimedService(m Message) (ServiceChange, error) {
	if m.PeerKey == "" || m.MsgID <= 0 || m.MediaKind != "service" {
		return ServiceUnchanged, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return ServiceUnchanged, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT INTO hidden_timed_services VALUES (?, ?) ON CONFLICT DO NOTHING`, m.PeerKey, m.MsgID)
	if err != nil {
		return ServiceUnchanged, err
	}
	recorded, err := result.RowsAffected()
	if err != nil {
		return ServiceUnchanged, err
	}
	result, err = tx.Exec(`DELETE FROM messages
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'service' AND text = ''`, m.PeerKey, m.MsgID)
	if err != nil {
		return ServiceUnchanged, err
	}
	removed, err := result.RowsAffected()
	if err != nil {
		return ServiceUnchanged, err
	}
	if removed > 0 {
		if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, m.PeerKey, m.MsgID); err != nil {
			return ServiceUnchanged, err
		}
	}
	if err := tx.Commit(); err != nil {
		return ServiceUnchanged, err
	}
	if recorded == 0 && removed == 0 {
		return ServiceUnchanged, nil
	}
	return ServiceHidden, nil
}
