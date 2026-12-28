package store

import (
	"context"
	"errors"
	"strings"
)

const maxActiveReplyReads = 64

var ErrReplyReadBusy = errors.New("Too many quote previews are loading. Try again.")

// ReplyRead owns an exact remote quote (id > 0) or a separate peer-wide
// keyboard prefix (id = 0) for this Store. All fields are guarded by
// refillMu. No identity remains after
// EndReplyRead, and the cap applies even when retired RPCs have not returned.
type ReplyRead struct {
	peer    string
	id      int
	epoch   uint64
	retired bool
	kept    bool
}

func (s *Store) BeginReplyRead(peer string, id int) (*ReplyRead, error) {
	if peer == "" || id <= 0 || id > 1<<31-1 {
		return nil, errors.New("Invalid quote source.")
	}
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if len(s.replyReads) >= maxActiveReplyReads {
		return nil, ErrReplyReadBusy
	}
	if s.replyReads == nil {
		s.replyReads = make(map[*ReplyRead]struct{})
	}
	read := &ReplyRead{peer: peer, id: id, epoch: s.autoDeleteEpoch}
	s.replyReads[read] = struct{}{}
	return read, nil
}

func (s *Store) EndReplyRead(read *ReplyRead) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	delete(s.replyReads, read)
}

func (s *Store) replyReadCurrentLocked(read *ReplyRead) bool {
	_, active := s.replyReads[read]
	return active && read.id > 0 && !read.retired && read.epoch <= s.autoDeleteEpoch && read.epoch >= s.droppedGen &&
		!s.removedAfterLocked(read.epoch, read.peer, read.id)
}

// ApplyReplyRead admits only this exact source, serialized with deletion
// commits and the timer refill epoch. A retained local deletion is already a
// canonical row: do not overwrite it from an older server answer.
// The callback must not perform network I/O or acquire refillMu.
func (s *Store) ApplyReplyRead(read *ReplyRead, apply func(write func(Message) error) error) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if !s.replyReadCurrentLocked(read) {
		return false, nil
	}
	if read.kept {
		return true, nil
	}
	return true, apply(func(m Message) error {
		if m.PeerKey != read.peer || m.MsgID != read.id {
			return errors.New("Quote read cannot write another message.")
		}
		if !s.replyReadCurrentLocked(read) {
			return nil
		}
		_, err := s.upsertMessage(m)
		return err
	})
}

// ReplyReadPreview is the admitted canonical lookup, including visibility.
// A deletion committed after the write but before this read retires the
// owner; there is no stale raw response to return instead.
func (s *Store) ReplyReadPreview(ctx context.Context, read *ReplyRead) (ReplyPreview, bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	if !s.replyReadCurrentLocked(read) {
		return ReplyPreview{}, false, nil
	}
	return s.ReplyPreviewOf(ctx, read.peer, read.id)
}

// These helpers are called under refillMu after the relevant database commit.
func (s *Store) retireReplyReadsLocked(peer string, id int) {
	for read := range s.replyReads {
		if read.peer == peer && (read.id == id || read.id == 0) {
			read.retired = true
		}
	}
}

// A committed dialog clear or removal retires all outstanding sources in that
// peer, including sources absent from the cache. The active reader cap bounds
// this scan; another peer or account is not affected.
func (s *Store) retirePeerReplyReadsLocked(peer string) {
	for read := range s.replyReads {
		if read.peer == peer {
			read.retired = true
		}
	}
}

func (s *Store) keepReplyReadsLocked(peer string, id int) {
	for read := range s.replyReads {
		if read.peer != peer {
			continue
		}
		if read.id == 0 {
			read.retired = true // A retained deleted row is not keyboard authority.
		} else if read.id == id {
			read.kept = true
		}
	}
}

// Common-sequence identities never match a channel or supergroup. The
// temporary index is bounded by active readers, not the deletion batch.
func (s *Store) retireCommonReplyReadsLocked(ids []int, exceptPeer string) {
	if len(s.replyReads) == 0 {
		return
	}
	byID := make(map[int][]*ReplyRead)
	for read := range s.replyReads {
		if read.peer != exceptPeer && (strings.HasPrefix(read.peer, "user:") || strings.HasPrefix(read.peer, "chat:")) {
			if read.id == 0 && len(ids) != 0 {
				read.retired = true // Common-sequence deletion may change a direct bot keyboard.
			} else {
				byID[read.id] = append(byID[read.id], read)
			}
		}
	}
	for _, id := range ids {
		for _, read := range byID[id] {
			read.retired = true
		}
	}
}
