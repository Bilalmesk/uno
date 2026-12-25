package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestProfileCountProofRetiredReplyCannotWrite(t *testing.T) {
	for _, mode := range []string{"same-id-relogin", "cancelled-context"} {
		t.Run(mode, func(t *testing.T) {
			m := dialogPageManager(t)
			m.state, m.self = StateReady, &Self{ID: 2}
			peer := store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, AccessHash: 991, Title: "Synthetic community", Members: 47}
			if err := m.st.UpsertPeer(peer); err != nil {
				t.Fatal(err)
			}
			entry, release := make(chan struct{}), make(chan struct{})
			full := &tg.ChannelFull{ID: 7}
			full.SetParticipantsCount(999)
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						if _, ok := in.(*tg.ChannelsGetFullChannelRequest); !ok {
							t.Fatalf("unexpected RPC %T", in)
						}
						close(entry)
						<-release
						*out.(*tg.MessagesChatFull) = tg.MessagesChatFull{FullChat: full, Chats: []tg.ChatClass{
							&tg.Channel{ID: 7, Title: "Synthetic community", Broadcast: true},
						}}
						// A response may already have completed while its caller
						// is being retired. The final local boundary must win.
						return nil
					}
				}),
			}})
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			done := make(chan error, 1)
			go func() {
				_, err := m.ChatPeerProfile(ctx, peer.Key)
				done <- err
			}()
			<-entry
			want := 47
			switch mode {
			case "same-id-relogin":
				m.mu.Lock()
				m.self, m.client, m.state = nil, nil, StateNeedPhone
				m.mu.Unlock()
				if err := m.st.WipeAccount(); err != nil {
					close(release)
					t.Fatal(err)
				}
				want = 51
				peer.Members = want
				if err := m.st.UpsertPeer(peer); err != nil {
					close(release)
					t.Fatal(err)
				}
				// Same Telegram account ID, but a fresh session and store
				// generation. No network is opened by the dummy client.
				m.mu.Lock()
				m.self, m.client, m.state = &Self{ID: 2}, telegram.NewClient(1, "unused", telegram.Options{}), StateReady
				m.mu.Unlock()
			case "cancelled-context":
				cancel()
			}
			close(release)
			if err := <-done; !errors.Is(err, ErrPeerProfileUnavailable) {
				t.Fatalf("retired profile must be unavailable: %v", err)
			}
			stored, err := m.st.GetPeer(peer.Key)
			if err != nil || stored.Members != want {
				t.Fatalf("old response contaminated count after retirement: got %d want %d: %v", stored.Members, want, err)
			}
		})
	}
}
