package store

import "errors"

// Each Store belongs to one account. A page obtains a request token before
// network I/O. While a request is active, remember only peers whose dialog
// rows are mutated or answered, without scanning the chat list.
type dialogRevision struct {
	mutation uint64
	response uint64
}

const maxDialogRevisionPeers = 8192

var ErrDialogSnapshotExpired = errors.New("dialog snapshot expired while the cache changed")

// A token cannot be reused with another account's Store.
type DialogSnapshotToken struct {
	owner    *Store
	sequence uint64
}

func (s *Store) BeginDialogSnapshot() DialogSnapshotToken {
	s.dialogMu.Lock()
	defer s.dialogMu.Unlock()
	s.dialogSequence++
	if s.dialogRequests == nil {
		s.dialogRequests = make(map[uint64]struct{})
		s.dialogRevisions = make(map[string]dialogRevision)
	}
	token := s.dialogSequence
	s.dialogRequests[token] = struct{}{}
	return DialogSnapshotToken{owner: s, sequence: token}
}

func (s *Store) EndDialogSnapshot(token DialogSnapshotToken) {
	if token.owner != s {
		return
	}
	s.dialogMu.Lock()
	defer s.dialogMu.Unlock()
	delete(s.dialogRequests, token.sequence)
	if len(s.dialogRequests) == 0 {
		s.dialogRequests = nil
		s.dialogRevisions = nil
	}
}

// Called while dialogMu is held. If a request is stalled while too many peers
// change, expire outstanding tokens instead of forgetting individual fences.
func (s *Store) rememberDialogRevision(peer string, revision dialogRevision) {
	if len(s.dialogRequests) == 0 {
		return
	}
	if _, exists := s.dialogRevisions[peer]; !exists && len(s.dialogRevisions) >= maxDialogRevisionPeers {
		s.dialogFloor = s.dialogSequence
		s.dialogRevisions = make(map[string]dialogRevision)
		return
	}
	s.dialogRevisions[peer] = revision
}

// Hold the same lock across local row writes and snapshot admission. A failed
// local write conservatively fences an outstanding page as well; the next
// freshly requested page can reconcile it without regressing live state.
func (s *Store) dialogMutation(peer string) func() {
	s.dialogMu.Lock()
	if len(s.dialogRequests) != 0 {
		s.dialogSequence++
		revision := s.dialogRevisions[peer]
		revision.mutation = s.dialogSequence
		s.rememberDialogRevision(peer, revision)
	}
	return s.dialogMu.Unlock
}

func (s *Store) UpsertDialogSnapshot(request DialogSnapshotToken, d Dialog) error {
	if request.owner != s {
		return ErrDialogSnapshotExpired
	}
	token := request.sequence
	s.dialogMu.Lock()
	defer s.dialogMu.Unlock()
	if _, ok := s.dialogRequests[token]; !ok || token <= s.dialogFloor {
		return ErrDialogSnapshotExpired
	}
	revision := s.dialogRevisions[d.PeerKey]
	if revision.mutation > token || revision.response > token {
		// Do not apply old top/order or old unread/mention counts, including
		// an old page that would rewind the comparison for the next page.
		// A fresh request may still lower a top after a confirmed deletion.
		return nil
	}
	if err := s.upsertDialog(d, true); err != nil {
		return err
	}
	revision.response = token
	s.rememberDialogRevision(d.PeerKey, revision)
	if token <= s.dialogFloor {
		return ErrDialogSnapshotExpired
	}
	return nil
}
