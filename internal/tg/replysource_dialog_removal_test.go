package tg

import (
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestReplyReadDialogRemovalOwnership(t *testing.T) {
	for _, channel := range []bool{false, true} {
		for _, action := range []DialogAction{DialogClear, DialogDelete} {
			for _, refused := range []bool{false, true} {
				for _, cached := range []bool{false, true} {
					label := "user"
					if channel {
						label = "channel"
					}
					if refused {
						label += "/refused"
					}
					if cached {
						label += "/cached"
					} else {
						label += "/absent"
					}
					t.Run(label+"/"+string(action), func(t *testing.T) {
						m, f := actionFixture(t, channel)
						other, _ := actionFixture(t, channel)
						const id = 40
						const old = "DUMMY-HELD-OLD"
						const independent = "DUMMY-INDEPENDENT"
						peer := f.state.Peer
						otherKey := "channel:30"
						otherPeer := store.Peer{Key: otherKey, Kind: store.KindChannel, ID: 30, AccessHash: 130}
						if err := m.st.UpsertPeer(otherPeer); err != nil {
							t.Fatal(err)
						}
						makeReply := func(p wire.PeerClass, text string) wire.MessagesMessagesClass {
							return &wire.MessagesMessages{Messages: []wire.MessageClass{&wire.Message{
								ID: id, PeerID: p, Date: 1000, Message: text,
							}}}
						}
						reply := makeReply(peer, old)
						api := &replyOwnershipRPC{reply: reply}
						api.onRead = func() {
							if cached {
								if err := m.st.UpsertMessage(store.Message{PeerKey: f.key, MsgID: id, TS: 1000, Text: "DUMMY-LOCAL"}); err != nil {
									t.Fatal(err)
								}
							}
							if refused {
								if channel && action == DialogDelete {
									f.failLeave = true
								} else {
									f.failClear = true
								}
							}
							// Simultaneously outstanding same-ID reads for another account
							// and another peer in this account are not part of this action.
							accountAPI := &replyOwnershipRPC{reply: makeReply(peer, independent)}
							accountAPI.onRead = func() {
								peerAPI := &replyOwnershipRPC{reply: makeReply(&wire.PeerChannel{ChannelID: 30}, independent)}
								peerAPI.onRead = func() {
									err := m.actOnDialog(t.Context(), f, f.key, action)
									if (err != nil) != refused {
										t.Fatalf("action outcome %v refused=%t", err, refused)
									}
									if _, e := m.st.GetMessage(f.key, id); (e == nil) != (refused && cached) {
										t.Fatalf("row after action %v refused=%t cached=%t", e, refused, cached)
									}
								}
								p, e := m.replySource(t.Context(), peerAPI, live(), otherKey, id)
								if e != nil || p.Text != independent {
									t.Fatalf("independent peer denied: %v %v", p, e)
								}
							}
							p, e := other.replySource(t.Context(), accountAPI, live(), f.key, id)
							if e != nil || p.Text != independent {
								t.Fatalf("independent store denied: %v %v", p, e)
							}
						}
						p, e := m.replySource(t.Context(), api, live(), f.key, id)
						row, re := m.st.GetMessage(f.key, id)
						again, ae := m.ReplySource(t.Context(), f.key, id)
						quotes, qe := m.st.FillReplyPreviews(t.Context(), f.key, []store.Message{{PeerKey: f.key, MsgID: 41, ReplyTo: id}})
						if qe != nil {
							t.Fatal(qe)
						}
						t.Logf("immediate=%q err=%v row=%q rowerr=%v cached=%q cachederr=%v page=%q", p.Text, e, row.Text, re, again.Text, ae, quotes[id].Text)
						if refused {
							if e != nil || p.Text == "" || re != nil || ae != nil || quotes[id].Text == "" {
								t.Fatal("refusal must not retire source")
							}
						} else if !errors.Is(e, ErrReplySourceGone) || p.Text != "" || re == nil || ae == nil || again.Text != "" || quotes[id].Text != "" {
							t.Fatal("committed dialog removal accepted an older held quote source")
						}
					})
				}
			}
		}
	}
}
