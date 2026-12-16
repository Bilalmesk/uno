package store

// CollectRefillEpoch marks the start of one asynchronous server history or
// dialog request. The counter is process-local and belongs to this account's
// Store; it stores no deleted peer, message identifier, or message content.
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
func (s *Store) ApplyRefillIfCurrent(epoch uint64, apply func(write func(Message) error) error) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if epoch != s.autoDeleteEpoch {
		return false, nil
	}
	err := apply(func(m Message) error {
		if epoch != s.autoDeleteEpoch {
			// The preceding write learned a timer for an already kept row
			// and removed it. The remaining old rows must not reinstate it.
			return nil
		}
		_, err := s.upsertMessage(m)
		return err
	})
	return epoch == s.autoDeleteEpoch, err
}
