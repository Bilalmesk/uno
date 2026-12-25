package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/tg"
)

type exactLinkedBotReply struct {
	reply func(int64) tg.UpdatesClass
	calls int
}

func (f *exactLinkedBotReply) MessagesStartBot(_ context.Context, req *tg.MessagesStartBotRequest) (tg.UpdatesClass, error) {
	f.calls++
	return f.reply(req.RandomID), nil
}

func TestBotStartExactMessageReply(t *testing.T) {
	for _, linked := range []bool{false, true} {
		kind := "plain"
		if linked {
			kind = "linked"
		}
		t.Run(kind, func(t *testing.T) {
			for _, scenario := range []struct {
				name string
				want int
			}{
				{"exact_after_same_peer", 88},
				{"mapped_foreign_peer", 0},
				{"unmapped", 0},
				{"conflicting", 0},
				{"inbound", 0},
				{"early_dispatch", 88},
			} {
				t.Run(scenario.name, func(t *testing.T) {
					m, plain := botFixture(t)
					ctx := context.Background()
					reply := func(id int64) tg.UpdatesClass {
						// Same-chat unrelated outgoing message first, as can
						// happen in an updates envelope with several sends.
						other := &tg.UpdateNewMessage{Message: &tg.Message{ID: 87, PeerID: &tg.PeerUser{UserID: 7}, Out: true, Date: 99, Message: "unrelated"}}
						exact := &tg.Message{ID: 88, PeerID: &tg.PeerUser{UserID: 7}, Out: true, Date: 100, Message: "/start"}
						if scenario.name == "mapped_foreign_peer" {
							exact.PeerID = &tg.PeerUser{UserID: 8}
						}
						if scenario.name == "inbound" {
							exact.Out = false
						}
						items := []tg.UpdateClass{
							other, &tg.UpdateMessageID{RandomID: id + 1, ID: 87},
							&tg.UpdateNewMessage{Message: exact},
						}
						switch scenario.name {
						case "unmapped":
						case "early_dispatch":
							m.synthMu.Lock()
							m.rememberEarlyIDLocked(id, 88)
							m.synthMu.Unlock()
						case "conflicting":
							items = append(items, &tg.UpdateMessageID{RandomID: id, ID: 87}, &tg.UpdateMessageID{RandomID: id, ID: 88})
						default:
							items = append(items, &tg.UpdateMessageID{RandomID: id, ID: 88})
						}
						return &tg.Updates{Updates: items}
					}
					var start func() (BotStartResult, error)
					var calls func() int
					if linked {
						api := &exactLinkedBotReply{reply: reply}
						token, err := m.prepareLinkedBot(api, "user:7", "case_A-1")
						if err != nil {
							t.Fatal(err)
						}
						start = func() (BotStartResult, error) { return m.startLinkedBot(ctx, api, "user:7", token) }
						calls = func() int { return api.calls }
					} else {
						plain.send = func(_ context.Context, req *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
							return reply(req.RandomID), nil
						}
						intro, err := m.botIntro(ctx, plain, "user:7")
						if err != nil || intro == nil {
							t.Fatalf("fixture intro: %v", err)
						}
						start = func() (BotStartResult, error) { return m.startPlainBot(ctx, plain, "user:7", intro.Attempt) }
						calls = func() int { return len(plain.ids) }
					}
					result, err := start()
					if err != nil {
						t.Fatal(err)
					}
					got := 0
					if result.Message != nil {
						got = result.Message.MsgID
					}
					if got != scenario.want {
						t.Fatalf("BOT_REPLY got=%d want=%d", got, scenario.want)
					}
					rows, err := m.st.Messages("user:7", 0, 10)
					if err != nil || (scenario.want == 0 && len(rows) != 0) || (scenario.want != 0 && (len(rows) != 1 || rows[0].MsgID != scenario.want)) {
						t.Fatalf("wrong cached rows: %+v err=%v", rows, err)
					}
					again, err := start()
					if err != nil || !again.Already || calls() != 1 {
						t.Fatalf("accepted start was retried: %+v %v calls=%d", again, err, calls())
					}
					m.synthMu.Lock()
					left := len(m.earlyIDs)
					m.synthMu.Unlock()
					if left != 0 {
						t.Fatalf("reservation leaked: %d", left)
					}
				})
			}
		})
	}
}
