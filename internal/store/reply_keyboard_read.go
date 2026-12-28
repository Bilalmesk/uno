package store

import (
	"database/sql"
	"strings"
)

// BeginReplyKeyboardRead reserves a bounded peer-wide keyboard snapshot,
// distinct from the quote read's exact message identity. The source is not
// known until history answers; an upsert of any row of that peer may introduce
// a newer markup. No persistent tombstone or cached keyboard is created.
func (s *Store) BeginReplyKeyboardRead(peer string) (*ReplyRead, error) {
	if !strings.HasPrefix(peer, "user:") || len(peer) <= len("user:") {
		return nil, ErrReplyReadBusy
	}
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if len(s.replyReads) >= maxActiveReplyReads {
		return nil, ErrReplyReadBusy
	}
	if s.replyReads == nil {
		s.replyReads = make(map[*ReplyRead]struct{})
	}
	read := &ReplyRead{peer: peer, epoch: s.autoDeleteEpoch} // id=0 is never a quote.
	s.replyReads[read] = struct{}{}
	return read, nil
}

func (s *Store) replyKeyboardReadCurrentLocked(read *ReplyRead) bool {
	_, active := s.replyReads[read]
	return active && read.id == 0 && !read.retired && read.epoch == s.autoDeleteEpoch
}

func (s *Store) ReplyKeyboardReadCurrent(read *ReplyRead) bool {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	return s.replyKeyboardReadCurrentLocked(read)
}

// ReplyKeyboardReadVisible consults only the local row's visibility and exact
// source metadata under the same lock that retires reads. It never reads a
// keyboard from cache or returns the cached message body. A source absent
// from this local view is deliberately unverified, not permission to revive it.
func (s *Store) ReplyKeyboardReadVisible(read *ReplyRead, id int, date, editDate int64) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if !s.replyKeyboardReadCurrentLocked(read) || id <= 0 || id > 1<<31-1 || date <= 0 ||
		editDate < 0 || (editDate != 0 && editDate < date) {
		return false, nil
	}
	var visible int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM messages
WHERE peer_key = ? AND msg_id = ? AND sender_key = ? AND ts = ? AND edit_ts = ?
  AND hidden = 0 AND deleted = 0 AND ttl = 0 AND auto_delete = 0
  AND forwarded = 0 AND out = 0 AND media_kind != 'service'`,
		read.peer, id, read.peer, date, editDate).Scan(&visible)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return visible == 1, err
}

// Called with refillMu held after a successful mutation, never for an exact
// quote read. The existing bounded active-reader cap limits each scan.
func (s *Store) retireReplyKeyboardReadsLocked(peer string) {
	for read := range s.replyReads {
		if read.id == 0 && read.peer == peer {
			read.retired = true
		}
	}
}
