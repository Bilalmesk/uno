package tg

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A send that is still in flight is exactly when an id can arrive with no
// stand-in to attach it to: the update comes through the dispatcher while the
// call is open, and the reply can carry an ID-only message. Losing it means the
// stand-in can never be removed by its identity - only by a guess at its text.
func TestAnEarlyMessageIDIsAttachedToTheStandIn(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, hub: NewHub()}

	const randomID, realID = int64(4242), 907
	// Register before issuing the RPC; the dispatcher can beat the reply.
	if !m.reserveSendID(randomID) {
		t.Fatal("reserve send")
	}
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: realID}); err != nil {
		t.Fatalf("early id: %v", err)
	}

	sm := m.standInMessage("user:1", randomID, "hello", "", "", 0)
	m.endStandInSend(randomID)
	m.synthMu.Lock()
	entry, ok := m.synth[randomID]
	_, kept := m.earlyIDs[randomID]
	m.synthMu.Unlock()
	if !ok {
		t.Fatalf("no stand-in was registered for the send")
	}
	if entry.RealID != realID {
		t.Fatalf("the stand-in has id %d, want the id that arrived first (%d)", entry.RealID, realID)
	}
	if kept {
		t.Fatalf("the early id was left behind after it was attached")
	}

	// With the id attached, the reader's removal is recorded against it, so the
	// copy that arrives later is dropped by identity rather than by text.
	if err := m.removeStandInHere("user:1", sm.MsgID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	drop, err := st.TakeStandInRemoval("user:1", realID)
	if err != nil {
		t.Fatalf("take removal: %v", err)
	}
	if !drop {
		t.Fatalf("the removal was not recorded against the id that arrived early")
	}
}

// A removal that cannot be recorded must not leave the entry marked deleted: the
// reader was told it failed, and a live entry that says "deleted" is eligible to
// suppress the real copy of a message that is still on screen.
func TestAFailedRemovalLeavesTheStandInLive(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st, hub: NewHub()}
	sm := m.standInMessage("user:1", 77, "hello", "", "", 0)

	// Close the store so both durable writes fail.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := m.removeStandInHere("user:1", sm.MsgID); err == nil {
		t.Fatalf("the removal reported success with the store closed")
	}
	m.synthMu.Lock()
	deleted := m.synth[77].Deleted
	m.synthMu.Unlock()
	if deleted {
		t.Fatalf("the entry was marked deleted even though the removal failed")
	}
}

// Exercise both actual send-reply envelopes. A mapping for a different random
// id is not interchangeable even if its message is in the same chat.
func TestSendReplyIDRequiresExactRandomID(t *testing.T) {
	const own int64 = 4242
	const other int64 = 4343
	id := func(random int64, real int) tg.UpdateClass {
		return &tg.UpdateMessageID{RandomID: random, ID: real}
	}
	cases := []struct {
		name string
		rows []tg.UpdateClass
		want int
	}{
		{"other first", []tg.UpdateClass{id(other, 808), id(own, 909)}, 909},
		{"own first", []tg.UpdateClass{id(own, 909), id(other, 808)}, 909},
		{"other only", []tg.UpdateClass{id(other, 808)}, 0},
		{"zero id", []tg.UpdateClass{id(own, 0)}, 0},
		{"same mapping repeated", []tg.UpdateClass{id(own, 909), id(own, 909)}, 909},
		{"conflicting mapping", []tg.UpdateClass{id(own, 909), id(own, 910)}, -1},
		{"nil mapping", []tg.UpdateClass{(*tg.UpdateMessageID)(nil), id(own, 909)}, 909},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, reply := range []tg.UpdatesClass{
				&tg.Updates{Updates: tc.rows},
				&tg.UpdatesCombined{Updates: tc.rows},
			} {
				m := &Manager{}
				if !m.reserveSendID(own) {
					t.Fatal("reserve send")
				}
				m.rememberSendReplyID(reply, own)
				if got := m.earlyIDs[own]; got != tc.want {
					t.Fatalf("%T: got %d, want %d", reply, got, tc.want)
				}
				// The public exact-ID lookup still exposes no positive ID for
				// contradictory mappings; the active reservation additionally
				// remembers the conflict so a later reply cannot resurrect it.
				if got := messageIDFromUpdates(reply, own); got != max(0, tc.want) {
					t.Fatalf("%T: parsed ID %d, want %d", reply, got, max(0, tc.want))
				}
				if _, ok := m.earlyIDs[other]; ok {
					t.Fatal("remembered another send's id")
				}
			}
		})
	}
	if got := messageIDFromUpdates(&tg.Updates{Updates: []tg.UpdateClass{id(0, 7)}}, 0); got != 0 {
		t.Fatal("correlated zero random id")
	}
	for _, reply := range []tg.UpdatesClass{nil, (*tg.Updates)(nil), (*tg.UpdatesCombined)(nil)} {
		if got := messageIDFromUpdates(reply, own); got != 0 {
			t.Fatalf("%T: nil reply returned %d", reply, got)
		}
	}
}

func TestIDOnlyReplyRemovalDoesNotSuppressAnotherSend(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, hub: NewHub()}
	const own int64 = 4242
	const other int64 = 4343
	if !m.reserveSendID(own) {
		t.Fatal("reserve send")
	}
	defer m.endStandInSend(own)
	m.rememberSendReplyID(&tg.UpdatesCombined{Updates: []tg.UpdateClass{
		&tg.UpdateMessageID{RandomID: other, ID: 808},
		&tg.UpdateMessageID{RandomID: own, ID: 909},
	}}, own)
	sm := m.standInMessage("user:1", own, "same text", "", "", 0)
	if err := m.removeStandInHere(sm.PeerKey, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if _, drop, err := m.matchStandIn(sm.PeerKey, sm.Text, sm.TS, 808); err != nil || drop {
		t.Fatalf("another send was suppressed: drop=%v err=%v", drop, err)
	}
	if _, drop, err := m.matchStandIn(sm.PeerKey, sm.Text, sm.TS, 909); err != nil || !drop {
		t.Fatalf("exact removed send was not suppressed: drop=%v err=%v", drop, err)
	}
}

func TestEarlyIDsBelongOnlyToInFlightSends(t *testing.T) {
	m := &Manager{}
	ctx := context.Background()
	deliver := func(randomID int64, id int) {
		t.Helper()
		if err := m.onMessageID(ctx, tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	const first int64 = 100
	if !m.reserveSendID(first) || m.reserveSendID(first) {
		t.Fatal("duplicate reservation was accepted")
	}
	deliver(first, 900)
	// More than the former 64-entry global reset limit. Unknown traffic
	// cannot evict a live send, even while other local RPCs are in flight.
	for i := int64(1); i <= 256; i++ {
		deliver(1000+i, int(i))
	}
	for i := int64(1); i <= 80; i++ {
		if !m.reserveSendID(2000 + i) {
			t.Fatal("reserve concurrent send")
		}
		deliver(2000+i, int(i))
	}
	if got := m.earlyIDs[first]; got != 900 {
		t.Fatalf("active mapping lost: %d", got)
	}
	if got := len(m.earlyIDs); got != 81 {
		t.Fatalf("unrelated traffic was retained: %d entries", got)
	}
	for i := int64(1); i <= 80; i++ {
		m.endStandInSend(2000 + i)
		deliver(2000+i, int(i)) // an update after the RPC ended
	}
	m.endStandInSend(first)
	deliver(first, 900)
	if got := len(m.earlyIDs); got != 0 {
		t.Fatalf("completed sends retained: %d", got)
	}
}

func TestConflictingEarlyIDsCannotAuthorizeRemoval(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, hub: NewHub()}
	randomID := m.beginStandInSend()
	defer m.endStandInSend(randomID)
	for _, id := range []int{900, 901, 900} {
		if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	sm := m.standInMessage("user:1", randomID, "same", "", "", 0)
	if m.synth[randomID].RealID != 0 {
		t.Fatal("contradictory early ID was used")
	}
	if err := m.removeStandInHere(sm.PeerKey, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{900, 901} {
		if _, drop, err := m.matchStandIn(sm.PeerKey, sm.Text, sm.TS, id); err != nil || drop {
			t.Fatalf("contradictory ID %d suppressed: drop=%v err=%v", id, drop, err)
		}
	}
}

func TestActualSendRPCReservesAndReleasesEarlyID(t *testing.T) {
	for _, media := range []bool{false, true} {
		for _, fail := range []bool{false, true} {
			t.Run(fmt.Sprintf("media=%v/fail=%v", media, fail), func(t *testing.T) {
				dir := t.TempDir()
				st, err := store.Open(filepath.Join(dir, "cache.db"))
				if err != nil {
					t.Fatal(err)
				}
				defer st.Close()
				path := filepath.Join(dir, "fixture")
				if err := os.WriteFile(path, []byte("owned fixture"), 0o600); err != nil {
					t.Fatal(err)
				}
				m := &Manager{st: st, hub: NewHub(), self: &Self{ID: 30}}
				refusal := errors.New("synthetic final RPC refusal")
				var sentID int64
				mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
						switch req := in.(type) {
						case *tg.UploadSaveFilePartRequest:
							out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
							return nil
						case *tg.MessagesSendMessageRequest:
							sentID = req.RandomID
						case *tg.MessagesSendMediaRequest:
							sentID = req.RandomID
						default:
							return fmt.Errorf("unexpected RPC %T", in)
						}
						m.synthMu.Lock()
						_, reserved := m.earlyIDs[sentID]
						m.synthMu.Unlock()
						if !reserved {
							return errors.New("final RPC began without an active reservation")
						}
						// The exact update reaches the real dispatcher handler
						// before the final RPC reply, amid unrelated updates.
						if err := m.onMessageID(ctx, tg.Entities{}, &tg.UpdateMessageID{RandomID: sentID, ID: 777}); err != nil {
							return err
						}
						for i := int64(1); i <= 80; i++ {
							if err := m.onMessageID(ctx, tg.Entities{}, &tg.UpdateMessageID{RandomID: sentID ^ i, ID: int(i)}); err != nil {
								return err
							}
						}
						if fail {
							return refusal
						}
						out.(*tg.UpdatesBox).Updates = &tg.Updates{}
						return nil
					}
				})
				m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
				var msg store.Message
				if media {
					msg, err = m.SendFile(t.Context(), "user:30", path, "fixture.txt", "text/plain", "hello", false)
				} else {
					msg, err = m.SendText(t.Context(), "user:30", "hello", 0, false, nil, 0)
				}
				if sentID == 0 || len(m.earlyIDs) != 0 {
					t.Fatalf("final RPC reservation not released: sent=%v active=%d", sentID != 0, len(m.earlyIDs))
				}
				if fail {
					if !errors.Is(err, refusal) || len(m.synth) != 0 {
						t.Fatalf("failed RPC left a stand-in or lost error: %v", err)
					}
					return
				}
				if err != nil || msg.MsgID < synthBase || m.synth[sentID].RealID != 777 {
					t.Fatalf("accepted RPC lost early exact ID: err=%v realID=%d", err, m.synth[sentID].RealID)
				}
			})
		}
	}
}

func TestMessageBearingSendReplySelectsExactIdentity(t *testing.T) {
	const own int64 = 99
	user := &tg.PeerUser{UserID: 30}
	other := &tg.PeerUser{UserID: 31}
	channel := &tg.PeerChannel{ChannelID: 30}
	row := func(peer tg.PeerClass, id int, text string) *tg.Message {
		return &tg.Message{PeerID: peer, ID: id, Out: true, Message: text}
	}
	target := row(user, 777, "owned result")
	channelTarget := row(channel, 777, "channel result")
	foreign := &tg.UpdateNewMessage{Message: row(other, 777, "other peer")}
	samePeer := &tg.UpdateNewMessage{Message: row(user, 778, "other send")}
	right := &tg.UpdateNewMessage{Message: target}
	mapping := &tg.UpdateMessageID{RandomID: own, ID: 777}
	conflict := &tg.UpdateMessageID{RandomID: own, ID: 778}
	for _, tc := range []struct {
		name  string
		peer  string
		rows  []tg.UpdateClass
		early int
		want  *tg.Message
	}{
		{"exact", "user:30", []tg.UpdateClass{foreign, samePeer, mapping, right}, 0, target},
		{"dispatcher only", "user:30", []tg.UpdateClass{foreign, samePeer, right}, 777, target},
		{"no correlation", "user:30", []tg.UpdateClass{right}, 0, nil},
		{"reply conflict", "user:30", []tg.UpdateClass{mapping, conflict, right}, 777, nil},
		{"dispatcher conflict", "user:30", []tg.UpdateClass{mapping, right}, 778, nil},
		{"other request mapping", "user:30", []tg.UpdateClass{&tg.UpdateMessageID{RandomID: 100, ID: 777}, right}, 0, nil},
		{"wrong peer", "user:30", []tg.UpdateClass{mapping, foreign}, 0, nil},
		{"channel", "channel:30", []tg.UpdateClass{foreign, mapping, &tg.UpdateNewChannelMessage{Message: channelTarget}}, 0, channelTarget},
		{"nil peer", "user:30", []tg.UpdateClass{mapping, &tg.UpdateNewMessage{Message: row((*tg.PeerUser)(nil), 777, "nil")}}, 0, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, reply := range []tg.UpdatesClass{&tg.Updates{Updates: tc.rows}, &tg.UpdatesCombined{Updates: tc.rows}} {
				m := &Manager{}
				if !m.reserveSendID(own) {
					t.Fatal("reserve send")
				}
				if tc.early > 0 {
					if err := m.onMessageID(t.Context(), tg.Entities{}, &tg.UpdateMessageID{RandomID: own, ID: tc.early}); err != nil {
						t.Fatal(err)
					}
				}
				if got := m.messageForSendReply(reply, own, tc.peer); got != tc.want {
					t.Fatalf("%T selected %+v, want %+v", reply, got, tc.want)
				}
			}
		})
	}
}

func TestActualSendKindsCacheOnlyCorrelatedReply(t *testing.T) {
	for _, kind := range []string{"text", "file", "sticker"} {
		for _, missing := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/missing=%v", kind, missing), func(t *testing.T) {
				dir := t.TempDir()
				st, err := store.Open(filepath.Join(dir, "cache.db"))
				if err != nil {
					t.Fatal(err)
				}
				defer st.Close()
				path := filepath.Join(dir, "fixture")
				if err := os.WriteFile(path, []byte("owned fixture"), 0o600); err != nil {
					t.Fatal(err)
				}
				m := &Manager{st: st, hub: NewHub(), self: &Self{ID: 30}, stickers: map[int64]MediaInfo{101: {DocID: 101, AccessHash: 17, FileRef: "AQID"}}}
				var randomID int64
				mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
						switch req := in.(type) {
						case *tg.UploadSaveFilePartRequest:
							out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
							return nil
						case *tg.MessagesSendMessageRequest:
							randomID = req.RandomID
						case *tg.MessagesSendMediaRequest:
							randomID = req.RandomID
						default:
							return fmt.Errorf("unexpected RPC %T", in)
						}
						m.synthMu.Lock()
						_, reserved := m.earlyIDs[randomID]
						m.synthMu.Unlock()
						if !reserved {
							return errors.New("no request reservation")
						}
						if err := m.onMessageID(ctx, tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: 777}); err != nil {
							return err
						}
						updates := []tg.UpdateClass{
							&tg.UpdateNewMessage{Message: &tg.Message{PeerID: &tg.PeerUser{UserID: 31}, ID: 777, Out: true, Message: "foreign peer"}},
							&tg.UpdateNewMessage{Message: &tg.Message{PeerID: &tg.PeerUser{UserID: 30}, ID: 778, Out: true, Message: "other send"}},
							&tg.UpdateMessageID{RandomID: randomID, ID: 777},
						}
						if !missing {
							updates = append(updates, &tg.UpdateNewMessage{Message: &tg.Message{PeerID: &tg.PeerUser{UserID: 30}, ID: 777, Out: true, Message: "actual result", Date: 1234}})
						}
						out.(*tg.UpdatesBox).Updates = &tg.UpdatesCombined{Updates: updates}
						return nil
					}
				})
				m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
				var msg store.Message
				switch kind {
				case "text":
					msg, err = m.SendText(t.Context(), "user:30", "hello", 0, false, nil, 0)
				case "file":
					msg, err = m.SendFile(t.Context(), "user:30", path, "fixture.txt", "text/plain", "hello", false)
				case "sticker":
					msg, err = m.SendSticker(t.Context(), "user:30", 101, false)
				}
				if err != nil || randomID == 0 || len(m.earlyIDs) != 0 {
					t.Fatalf("send did not release reservation: err=%v active=%d", err, len(m.earlyIDs))
				}
				if missing {
					if msg.MsgID < synthBase || m.synth[randomID].RealID != 777 {
						t.Fatalf("missing exact reply did not keep its own stand-in: %+v", msg)
					}
				} else if msg.MsgID != 777 || msg.Text != "actual result" {
					t.Fatalf("wrong message was cached: %+v", msg)
				}
				if row, err := st.GetMessage("user:30", 778); err == nil {
					t.Fatalf("other request entered this chat: %+v", row)
				}
				if missing {
					if row, err := st.GetMessage("user:30", 777); err == nil {
						t.Fatalf("foreign peer entered this chat: %+v", row)
					}
				}
			})
		}
	}
}
