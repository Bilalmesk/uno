package store

import "encoding/json"

// EditVersion is one version a message has had: what it said, and when it said
// it. The timestamp is the edit time of the version that replaced it, which is
// the closest thing Telegram gives us to "this is when this text was current".
type EditVersion struct {
	Text string `json:"text"`
	TS   int64  `json:"ts"`
}

// MaxEditHistory bounds the list. A message edited a hundred times should not
// carry a hundred copies of itself into every page load; the newest versions
// are the ones a person is looking for, and the oldest are the ones nobody
// scrolls back to.
const MaxEditHistory = 20

// decodeEditHistory reads the stored list, and never fails a read over it: a
// row written by a version that stored something else, or a truncated write,
// costs the history rather than the message.
func decodeEditHistory(raw string) []EditVersion {
	if raw == "" {
		return nil
	}
	var versions []EditVersion
	if err := json.Unmarshal([]byte(raw), &versions); err != nil {
		return nil
	}
	out := versions[:0]
	for _, v := range versions {
		if v.Text != "" {
			out = append(out, v)
		}
	}
	return out
}

// Versions is every version this message has had, oldest first, ending with
// what it says now. A row written before the history column existed has one
// previous version and no list, so its list is derived from that version rather
// than migrated: the same text the row has always shown, in the same place.
func (m Message) Versions() []EditVersion {
	versions := decodeEditHistory(m.EditHistory)
	if len(versions) == 0 && m.PrevText != "" && m.PrevText != m.Text {
		versions = []EditVersion{{Text: m.PrevText, TS: m.PrevTS}}
	}
	if m.Text != "" && (len(versions) == 0 || versions[len(versions)-1].Text != m.Text) {
		versions = append(versions, EditVersion{Text: m.Text, TS: m.EditTS})
	}
	return versions
}

// historyAllowed is the one place that answers whether the wording a message
// had before its current text may be kept at all.
//
// It is deliberately strict. Protection is compared rather than tested for
// truthiness, and only a positive "allowed" from Telegram counts: "unknown" is
// not permission, and a row written before the answer existed keeps no history
// until one arrives. A timed message is the other person's timer, a deleted
// message is one they took back, and a hidden edit is one the server chose not
// to announce - keeping the older wording in any of those is keeping something
// that was not ours to keep.
func historyAllowed(deleted bool, ttl int, protection Protection, editHide bool) bool {
	if deleted || ttl > 0 || editHide {
		return false
	}
	return protection == ProtectionAllowed
}

// HistoryAllowed is historyAllowed for a row.
func (m Message) HistoryAllowed() bool {
	return historyAllowed(m.Deleted, m.TTL, m.Noforwards, m.EditHide != nil && *m.EditHide)
}

// PurgeEditHistory drops every version list this store holds, and the single
// previous version kept beside it.
//
// It is what turning "keep edits" off runs: a retention setting that is turned
// off must not leave behind what it collected, and the row must not keep the
// older wording in prev_text either, which is the same text in a different
// column.
func (s *Store) PurgeEditHistory() error {
	_, err := s.db.Exec(`UPDATE messages SET edit_history = '', prev_text = '', prev_ts = 0
		WHERE edit_history != '' OR prev_text != '' OR prev_ts != 0`)
	return err
}
