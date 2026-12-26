package tg

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Hold each network phase separately. A verified join must be observable
// while the last read is still blocked, even after the HTTP caller leaves.
func TestVerifiedJoinBeforeDialogRefresh(t *testing.T) {
	for _, test := range []string{"current", "retired", "newer message", "wrong peer", "verification timeout"} {
		t.Run(test, func(t *testing.T) {
			m := dialogPageManager(t)
			m.state, m.self, m.runContext = StateReady, &Self{ID: 2}, t.Context()
			const key = "channel:61"
			if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 61, AccessHash: 161, Title: "Joined"}); err != nil {
				t.Fatal(err)
			}
			retry, stop := context.WithTimeout(t.Context(), 10*time.Second)
			defer stop()
			request, cancel := context.WithCancel(t.Context())
			defer cancel()
			entered := make(chan string, 3)
			advance := make(chan struct{}, 3)
			hold := func(ctx context.Context, phase string) error {
				start := time.Now()
				entered <- phase
				select {
				case <-advance:
				case <-ctx.Done():
					return ctx.Err()
				}
				t.Logf("synthetic %s held for %s", phase, time.Since(start))
				return nil
			}
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
						switch r := in.(type) {
						case *tg.ChannelsJoinChannelRequest:
							if err := hold(ctx, "join"); err != nil {
								return err
							}
							out.(*tg.MessagesChatInviteJoinResultBox).ChatInviteJoinResult = &tg.MessagesChatInviteJoinResultOk{Updates: &tg.UpdatesTooLong{}}
						case *tg.ChannelsGetParticipantRequest:
							if err := hold(ctx, "membership"); err != nil {
								return err
							}
							out.(*tg.ChannelsChannelParticipant).Participant = &tg.ChannelParticipantSelf{UserID: 2}
						case *tg.MessagesGetPeerDialogsRequest:
							if len(r.Peers) != 1 {
								return errors.New("expected one dialog")
							}
							peer := r.Peers[0].(*tg.InputDialogPeer).Peer.(*tg.InputPeerChannel)
							if peer.ChannelID != 61 || peer.AccessHash != 161 {
								return errors.New("wrong channel")
							}
							if err := hold(ctx, "dialog"); err != nil {
								return err
							}
							var id int64 = 61
							if test == "wrong peer" {
								id = 62
							}
							out.(*tg.MessagesPeerDialogs).Dialogs = []tg.DialogClass{&tg.Dialog{Peer: &tg.PeerChannel{ChannelID: id}, TopMessage: 9, UnreadCount: 3, ReadInboxMaxID: 6}}
						default:
							t.Errorf("unexpected full sync or duplicate RPC %T", in)
							return errors.New("unexpected request")
						}
						return nil
					}
				}),
			}})
			type outcome struct {
				status ChannelJoinStatus
				err    error
			}
			result := make(chan outcome, 1)
			finished := make(chan struct{})
			go func() {
				defer close(finished)
				status, err := m.JoinChannel(request, key)
				result <- outcome{status, err}
			}()
			defer func() {
				cancel()
				close(advance)
				<-finished
				m.background.Wait()
			}()
			wait := func(phase string) {
				t.Helper()
				select {
				case got := <-entered:
					if got != phase {
						t.Fatalf("got %s before %s", got, phase)
					}
				case <-time.After(3 * time.Second):
					t.Fatalf("never reached %s", phase)
				}
			}
			for _, phase := range []string{"join", "membership"} {
				wait(phase)
				time.Sleep(5 * time.Millisecond)
				select {
				case early := <-result:
					t.Fatalf("joined before %s finished: %+v", phase, early)
				default:
				}
				if rows, err := m.st.Dialogs(); err != nil || len(rows) != 0 {
					t.Fatalf("premature dialog: %+v %v", rows, err)
				}
				if phase == "membership" && test == "verification timeout" {
					cancel()
				} else {
					advance <- struct{}{}
				}
			}
			select {
			case got := <-result:
				if test == "verification timeout" {
					if got.status != "" || !errors.Is(got.err, ErrJoinUnconfirmed) {
						t.Fatalf("timeout: %+v", got)
					}
					if _, err := m.JoinChannel(retry, key); !errors.Is(err, ErrJoinUnconfirmed) {
						t.Fatalf("accepted join replayed: %v", err)
					}
					return
				}
				if got.status != channelJoined || got.err != nil {
					t.Fatalf("join: %+v", got)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("membership confirmation waited for the dialog read")
			}
			cancel()
			wait("dialog")
			if _, _, known, err := m.st.HistoryReadMarkers(t.Context(), key); err != nil || known {
				t.Fatalf("unexpected read cursor: known=%v err=%v", known, err)
			}
			time.Sleep(15 * time.Millisecond)
			rows, err := m.st.Dialogs()
			if err != nil || len(rows) != 1 || rows[0].PeerKey != key || rows[0].TopMessage != 0 || rows[0].Unread != 0 {
				t.Fatalf("initial dialog: %+v %v", rows, err)
			}
			if _, err := m.JoinChannel(retry, key); err == nil {
				t.Fatal("duplicate join during refresh")
			}
			if test == "retired" {
				m.mu.Lock()
				m.self = &Self{ID: 3}
				m.mu.Unlock()
			}
			if test == "newer message" {
				if err := m.st.TouchDialog(key, 12, time.Now().Unix(), 1); err != nil {
					t.Fatal(err)
				}
			}
			advance <- struct{}{}
			m.background.Wait()
			rows, err = m.st.Dialogs()
			if err != nil || len(rows) != 1 || rows[0].PeerKey != key {
				t.Fatalf("dialogs: %+v %v", rows, err)
			}
			top, unread := 0, 0
			if test == "current" {
				top, unread = 9, 3
			}
			if test == "newer message" {
				top, unread = 12, 1
			}
			if rows[0].TopMessage != top || rows[0].Unread != unread {
				t.Fatalf("late dialog: %+v", rows[0])
			}
		})
	}
}
