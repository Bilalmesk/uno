package store

import (
	"errors"
	"testing"
)

func TestReplyReadOwnershipCapAndIdentity(t *testing.T) {
	s := openTest(t)
	other := openTest(t)
	var reads []*ReplyRead
	for i := 0; i < maxActiveReplyReads; i++ {
		r, err := s.BeginReplyRead("user:2", i+1)
		if err != nil {
			t.Fatal(err)
		}
		reads = append(reads, r)
	}
	if _, err := s.BeginReplyRead("channel:2", 1); !errors.Is(err, ErrReplyReadBusy) {
		t.Fatalf("cap: %v", err)
	}
	r := reads[0]
	if ok, err := other.ApplyReplyRead(r, func(write func(Message) error) error {
		t.Fatal("foreign store admitted token")
		return nil
	}); ok || err != nil {
		t.Fatalf("foreign token: %v %v", ok, err)
	}
	if _, err := s.ApplyReplyRead(r, func(write func(Message) error) error {
		return write(Message{PeerKey: "channel:2", MsgID: 1, Text: "wrong identity"})
	}); err == nil {
		t.Fatal("token admitted a different identity")
	}
	s.EndReplyRead(r)
	s.EndReplyRead(r)
	if ok, err := s.ApplyReplyRead(r, func(write func(Message) error) error {
		t.Fatal("ended token admitted")
		return nil
	}); ok || err != nil {
		t.Fatalf("ended token: %v %v", ok, err)
	}
	again, err := s.BeginReplyRead("channel:2", 1)
	if err != nil {
		t.Fatal(err)
	}
	s.EndReplyRead(again)
	for _, read := range reads[1:] {
		s.EndReplyRead(read)
	}
	if len(s.replyReads) != 0 {
		t.Fatal("token not cleaned up")
	}
}

func TestReplyReadOwnershipCommittedDeletion(t *testing.T) {
	s := openTest(t)
	other := openTest(t)
	begin := func(st *Store, peer string, id int) *ReplyRead {
		t.Helper()
		read, err := st.BeginReplyRead(peer, id)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { st.EndReplyRead(read) })
		return read
	}
	a := begin(s, "user:2", 40)
	b := begin(s, "chat:9", 40)
	c := begin(s, "channel:7", 40)
	d := begin(s, "user:2", 41)
	e := begin(other, "user:2", 40)
	if err := s.DeleteCommonMessages([]int{40}); err != nil {
		t.Fatal(err)
	}
	// Even absent common IDs retire, but same-ID channel, different ID,
	// and another Store stay independent.
	for _, item := range []struct {
		st   *Store
		read *ReplyRead
		want bool
	}{{s, a, false}, {s, b, false}, {s, c, true}, {s, d, true}, {other, e, true}} {
		ok, err := item.st.ApplyReplyRead(item.read, func(write func(Message) error) error {
			return write(Message{PeerKey: item.read.peer, MsgID: item.read.id, Text: "DUMMY"})
		})
		if err != nil || ok != item.want {
			t.Fatalf("identity %s/%d admitted=%v want=%v err=%v", item.read.peer, item.read.id, ok, item.want, err)
		}
	}
	// A committed deletion between admission and final canonical cache read
	// retires that same token even though its write had succeeded already.
	if err := s.DeleteMessage("channel:7", 40); err != nil {
		t.Fatal(err)
	}
	if p, ok, err := s.ReplyReadPreview(t.Context(), c); err != nil || ok || p.Text != "" {
		t.Fatalf("post-write deletion leaked: %+v %v %v", p, ok, err)
	}
	// Cleanup does not leave an arbitrary permanent tombstone. A later live
	// reply is its own request and the server decides whether it exists.
	fresh := begin(s, "channel:7", 40)
	if ok, err := s.ApplyReplyRead(fresh, func(write func(Message) error) error {
		return write(Message{PeerKey: "channel:7", MsgID: 40, Text: "DUMMY-FRESH"})
	}); err != nil || !ok {
		t.Fatalf("fresh request improperly retired: %v %v", ok, err)
	}
}
