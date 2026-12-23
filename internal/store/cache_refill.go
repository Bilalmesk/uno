package store

import (
	"fmt"
	"log"
)

// autoDeleteRemoval is one row that was removed because it was set to disappear
// on its own, kept with the generation the removal happened at. A refill that
// started before it can then skip exactly that row instead of throwing its whole
// page away, which is what a single global counter forced it to do: one chat's
// timer invalidated every page that happened to be in flight.
type autoDeleteRemoval struct {
	peerKey string
	msgID   int
	gen     uint64
}

// maxAutoDeleteRemovals bounds that record. A refill older than the oldest entry
// still kept is rejected outright rather than applied partially, so the
// guarantee that a removed row cannot come back never weakens quietly.
const maxAutoDeleteRemovals = 1000

// recordAutoDeleteRemovalsLocked advances the generation once and remembers the
// rows it moved for. Called with refillMu held.
func (s *Store) recordAutoDeleteRemovalsLocked(rows []autoDeleteRemoval) {
	s.autoDeleteEpoch++
	for i := range rows {
		rows[i].gen = s.autoDeleteEpoch
	}
	s.removals = append(s.removals, rows...)
	if extra := len(s.removals) - maxAutoDeleteRemovals; extra > 0 {
		s.droppedGen = s.removals[extra-1].gen
		s.removals = append([]autoDeleteRemoval(nil), s.removals[extra:]...)
	}
}

func (s *Store) recordAutoDeleteRemovalLocked(peerKey string, msgID int) {
	s.recordAutoDeleteRemovalsLocked([]autoDeleteRemoval{{peerKey: peerKey, msgID: msgID}})
}

// removedAfterLocked reports whether this row was removed for its timer after
// the given generation. Called with refillMu held.
func (s *Store) removedAfterLocked(gen uint64, peerKey string, msgID int) bool {
	for i := len(s.removals) - 1; i >= 0; i-- {
		row := s.removals[i]
		if row.gen <= gen {
			return false
		}
		if row.msgID == msgID && row.peerKey == peerKey {
			return true
		}
	}
	return false
}

// CollectRefillEpoch marks the start of one asynchronous server history or
// dialog request. The counter is process-local and belongs to this account's
// Store; the removal record it is compared against holds peer keys and message
// identifiers, and no message content.
func (s *Store) CollectRefillEpoch() uint64 {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	return s.autoDeleteEpoch
}

// ApplyRefillIfCurrent serializes a batch of local writes, after the remote
// request completes, with confirmed auto-delete removals. A previous reply
// cannot re-index a timed message still present in the old server snapshot.
// The callback must not perform network I/O or take the refill lock again.
// It uses the provided writer rather than calling UpsertMessage itself.
func (s *Store) ApplyRefillIfCurrent(epoch uint64, apply func(write func(Message) error, flush func() error) error) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if epoch > s.autoDeleteEpoch || epoch < s.droppedGen {
		// A generation from a later life of this store, or one older than the
		// removal record can still describe. Rejected outright rather than
		// applied partially: this is the case where applying part of the page
		// could let a removed row back in.
		if epoch < s.droppedGen {
			log.Printf("uno: refill generation %d is older than the removal record (%d): rejecting the page", epoch, s.droppedGen)
		}
		return false, nil
	}
	// Apply the page, skipping exactly the rows removed since it started. That
	// covers a page that arrived after a removal elsewhere in the account, and
	// the same page learning a timer for one of its own rows half way through:
	// the filter is checked per row, so the row removed a moment ago cannot be
	// written back by a later duplicate in the same reply.
	// A page is written in one transaction, not one per message. The page is what
	// arrived together, and fifty commits for one arrival is most of the cost of
	// caching it. Rows removed since the page started are still skipped one by
	// one, and a failure anywhere rolls the whole page back: a page that
	// half-landed would leave a gap the reader cannot tell from history that has
	// not arrived yet.
	var pending []Message
	var removed []Message
	flush := func() error {
		if len(pending) == 0 {
			return nil
		}
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		for i, m := range pending {
			if s.removedAfterLocked(epoch, m.PeerKey, m.MsgID) {
				continue
			}
			gone, err := s.upsertMessageTx(tx, m)
			if err != nil {
				return fmt.Errorf("message %d of the page (%s %d): %w", i+1, m.PeerKey, m.MsgID, err)
			}
			if gone {
				removed = append(removed, m)
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		pending = nil
		for _, m := range removed {
			s.recordAutoDeleteRemovalLocked(m.PeerKey, m.MsgID)
		}
		removed = nil
		return nil
	}
	// A row that carries its own path - a service message, or one that may remove
	// itself as it lands - is written the way it always was, after whatever is
	// buffered ahead of it. The removal record it writes is then visible to a
	// later duplicate in the same page, which is the rule that keeps a removed
	// row from coming back inside one reply.
	write := func(m Message) error {
		if s.removedAfterLocked(epoch, m.PeerKey, m.MsgID) {
			return nil
		}
		if m.AutoDelete || (m.MediaKind == "service" && m.Text == "") {
			if err := flush(); err != nil {
				return err
			}
			_, err := s.upsertMessage(m)
			return err
		}
		pending = append(pending, m)
		return nil
	}
	err := apply(write, flush)
	if err != nil {
		return true, err
	}
	return true, flush()
}
