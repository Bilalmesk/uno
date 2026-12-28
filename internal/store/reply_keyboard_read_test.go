package store

import (
	"errors"
	"testing"
)

func replyKeyboardReadFixture(t *testing.T, s *Store, peer string) {
	t.Helper()
	if err := s.UpsertMessage(Message{PeerKey: peer, SenderKey: peer, MsgID: 30, TS: 100, EditTS: 110, Text: "DO NOT PROJECT THIS CACHE BODY"}); err != nil {
		t.Fatal(err)
	}
}

func TestReplyKeyboardReadLeaseCapAndIdentity(t *testing.T) {
	s, other := openTest(t), openTest(t)
	replyKeyboardReadFixture(t, s, "user:7")
	var reads []*ReplyRead
	for i := 0; i < maxActiveReplyReads; i++ {
		read, err := s.BeginReplyKeyboardRead("user:7")
		if err != nil {
			t.Fatal(err)
		}
		reads = append(reads, read)
	}
	first := reads[0]
	if _, err := s.BeginReplyRead("user:7", 30); !errors.Is(err, ErrReplyReadBusy) {
		t.Fatalf("keyboard leases did not share cap: %v", err)
	}
	if other.ReplyKeyboardReadCurrent(first) || !s.ReplyKeyboardReadCurrent(first) {
		t.Fatal("lease crossed stores or was not active")
	}
	if ok, err := s.ReplyKeyboardReadVisible(first, 30, 100, 110); err != nil || !ok {
		t.Fatalf("visible metadata refused: %v %v", ok, err)
	}
	if _, ok, err := s.ReplyReadPreview(t.Context(), first); err != nil || ok {
		t.Fatalf("keyboard lease admitted quote preview: %v %v", ok, err)
	}
	if ok, err := s.ApplyReplyRead(first, func(func(Message) error) error {
		t.Fatal("keyboard lease entered quote write")
		return nil
	}); err != nil || ok {
		t.Fatalf("keyboard lease admitted quote write: %v %v", ok, err)
	}
	s.EndReplyRead(first)
	s.EndReplyRead(first)
	if s.ReplyKeyboardReadCurrent(first) {
		t.Fatal("ended keyboard lease remains active")
	}
	quote, err := s.BeginReplyRead("user:7", 30)
	if err != nil {
		t.Fatal(err)
	}
	if s.ReplyKeyboardReadCurrent(quote) {
		t.Fatal("quote lease admitted keyboard read")
	}
	s.EndReplyRead(quote)
	for _, r := range reads[1:] {
		s.EndReplyRead(r)
	}
	if len(s.replyReads) != 0 {
		t.Fatal("lease not released")
	}
}

func TestReplyKeyboardReadCommittedMutations(t *testing.T) {
	for _, mode := range []string{"same-second upsert", "service", "hide", "hide-unhide", "keep", "exact absent", "exact deletion", "common absent", "common kept", "clear", "remove"} {
		t.Run(mode, func(t *testing.T) {
			s, other := openTest(t), openTest(t)
			replyKeyboardReadFixture(t, s, "user:7")
			replyKeyboardReadFixture(t, s, "user:8")
			replyKeyboardReadFixture(t, other, "user:7")
			begin := func(st *Store, key string) *ReplyRead {
				t.Helper()
				r, err := st.BeginReplyKeyboardRead(key)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { st.EndReplyRead(r) })
				return r
			}
			lease, sibling, outside := begin(s, "user:7"), begin(s, "user:8"), begin(other, "user:7")
			quote, err := s.BeginReplyRead("user:7", 70)
			if err != nil {
				t.Fatal(err)
			}
			defer s.EndReplyRead(quote)
			switch mode {
			case "same-second upsert":
				replyKeyboardReadFixture(t, s, "user:7")
			case "service":
				_, err = s.InsertServiceMessage(Message{PeerKey: "user:7", MsgID: 31, TS: 120, MediaKind: "service", MediaJSON: "{}"})
			case "hide":
				_, err = s.HideMessage("user:7", 30, true)
			case "hide-unhide":
				_, err = s.HideMessage("user:7", 30, true)
				if err == nil {
					_, err = s.HideMessage("user:7", 30, false)
				}
			case "keep":
				_, err = s.MarkDeleted("user:7", 30, 120)
			case "exact absent":
				err = s.DeleteMessage("user:7", 31)
			case "exact deletion":
				err = s.DeleteMessage("user:7", 30)
			case "common absent":
				err = s.DeleteCommonMessages([]int{31})
			case "common kept":
				// Exact identity is needed for a common retained row.
				err = s.DeleteMessage("user:8", 30)
				if err == nil {
					_, _, _, err = s.MarkCommonDeleted(30, 120)
				}
			case "clear":
				err = s.ClearDialogHistory("user:7")
			case "remove":
				err = s.DeleteDialog("user:7")
			}
			if err != nil {
				t.Fatal(err)
			}
			if s.ReplyKeyboardReadCurrent(lease) {
				t.Fatal("mutation did not retire keyboard scope")
			}
			if ok, err := s.ReplyKeyboardReadVisible(lease, 30, 100, 110); err != nil || ok {
				t.Fatalf("retired visibility: %v %v", ok, err)
			}
			if !other.ReplyKeyboardReadCurrent(outside) {
				t.Fatal("another account retired")
			}
			common := mode == "common absent" || mode == "common kept"
			if s.ReplyKeyboardReadCurrent(sibling) == common {
				t.Fatalf("unrelated peer scope incorrect (common=%v)", common)
			}
			if mode != "clear" && mode != "remove" {
				if ok, err := s.ApplyReplyRead(quote, func(func(Message) error) error { return nil }); !ok || err != nil {
					t.Fatalf("ordinary different-ID quote read retired: %v %v", ok, err)
				}
			}
			fresh := begin(s, "user:7")
			if !s.ReplyKeyboardReadCurrent(fresh) {
				t.Fatal("permanent tombstone")
			}
		})
	}
}

func TestReplyKeyboardReadFailedMutation(t *testing.T) {
	s := openTest(t)
	replyKeyboardReadFixture(t, s, "user:7")
	r, err := s.BeginReplyKeyboardRead("user:7")
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndReplyRead(r)
	if _, err := s.db.Exec(`CREATE TRIGGER keyboard_fixture_fail BEFORE UPDATE ON messages
WHEN old.peer_key = 'user:7' BEGIN SELECT RAISE(ABORT, 'fixture refusal'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.HideMessage("user:7", 30, true); err == nil {
		t.Fatal("failed hide unexpectedly committed")
	}
	if err := s.UpsertMessage(Message{PeerKey: "user:7", SenderKey: "user:7", MsgID: 30, TS: 100, EditTS: 110, Text: "attempted edit"}); err == nil {
		t.Fatal("failed edit unexpectedly committed")
	}
	if !s.ReplyKeyboardReadCurrent(r) {
		t.Fatal("failed mutation retired a valid lease")
	}
	if ok, err := s.ReplyKeyboardReadVisible(r, 30, 100, 110); err != nil || !ok {
		t.Fatalf("uncommitted change replaced source: %v %v", ok, err)
	}
}
