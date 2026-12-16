package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Opening a public channel link is a read, never a join. The interface below is
// the whole of what this file may do with the network: resolve a username, and
// read history. No join, import or invite method appears in it, so a path that
// tried to subscribe the account would not compile rather than being caught in
// review. That is the read-only property as a type-level fact.
type usernameLinkRPC interface {
	ContactsResolveUsername(context.Context, *tg.ContactsResolveUsernameRequest) (*tg.ContactsResolvedPeer, error)
}

type historyReadRPC interface {
	MessagesGetHistory(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error)
}

type publicChannelRPC interface {
	usernameLinkRPC
	historyReadRPC
}

// The three outcomes are separate on purpose: "private" and "not available"
// have to read differently to a person, and neither may be the session or the
// transport failing.
var (
	errChannelPrivate = errors.New("that chat is private")
	errChannelInvalid = errors.New("that chat cannot be opened from here")
	errChannelRead    = errors.New("Telegram did not return this channel's history.")
)

// PublicChannelResult is what the window needs to show a public channel without
// joining it: the peer, its title, and the newest messages Telegram was willing
// to hand over.
type PublicChannelResult struct {
	Peer    string
	Title   string
	History []store.Message
	// Joined says whether this account already takes part in the channel.
	// Telegram sets Left on a public channel the account is not in, and that is
	// the only membership signal a read can see: reading never changes it.
	Joined bool
	// JoinRequest says the channel only lets people in with an admin's
	// approval. It is Telegram's own flag on the channel, so the button can say
	// "Request to join" instead of promising a join that will not happen.
	JoinRequest bool
	// channel is the resolved channel itself, so the caller can cache its
	// access hash without this function writing peer rows: the read stays a
	// read, and the caller decides what to keep.
	channel *tg.Channel
}

// previewLimit is how much history a public-channel preview asks for. Telegram
// caps this per request; 20 is one screen and matches the re-fetch in catchUp.
const previewLimit = 20

// readPublicChannel resolves a username and reads its history without joining.
// current is the same guard checkChatInvite uses: it is consulted before every
// call that would leave a mark, so a retired request cannot write anything.
func (m *Manager) readPublicChannel(ctx context.Context, rpc publicChannelRPC, username string,
	limit int, current func() bool) (PublicChannelResult, error) {
	if limit <= 0 || limit > previewLimit {
		limit = previewLimit
	}
	check := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if current != nil && !current() {
			return errChannelInvalid
		}
		return nil
	}
	if err := check(); err != nil {
		return PublicChannelResult{}, err
	}
	resolved, err := rpc.ContactsResolveUsername(ctx, &tg.ContactsResolveUsernameRequest{Username: username})
	if err != nil {
		return PublicChannelResult{}, channelError(err)
	}
	if resolved == nil {
		return PublicChannelResult{}, errChannelInvalid
	}
	channel, ok := resolvedPeerChannel(resolved)
	if !ok {
		// A username can name a user or a basic group; only a channel is read
		// this way, and saying so is better than reading the wrong thing.
		return PublicChannelResult{}, errChannelInvalid
	}
	key := channelKey(channel)
	if key == "" {
		return PublicChannelResult{}, errChannelInvalid
	}
	if err := check(); err != nil {
		return PublicChannelResult{}, err
	}
	history, err := readHistoryResponse(ctx, rpc, &tg.MessagesGetHistoryRequest{
		Peer:  &tg.InputPeerChannel{ChannelID: channel.ID, AccessHash: channel.AccessHash},
		Limit: limit,
	}, func() bool { return check() == nil })
	if err != nil {
		return PublicChannelResult{}, channelError(err)
	}
	if err := check(); err != nil {
		return PublicChannelResult{}, err
	}
	result := PublicChannelResult{
		Peer:        key,
		Title:       channel.Title,
		Joined:      !channel.Left,
		JoinRequest: channel.JoinRequest,
		channel:     channel,
	}
	switch v := history.(type) {
	case *tg.MessagesChannelMessages:
		if v == nil {
			return PublicChannelResult{}, errChannelRead
		}
		for _, msg := range v.Messages {
			full, ok := msg.(*tg.Message)
			if !ok || full == nil {
				continue
			}
			result.History = append(result.History, m.cacheMessage(key, full))
		}
	case *tg.MessagesMessages:
		if v == nil {
			return PublicChannelResult{}, errChannelRead
		}
		for _, msg := range v.Messages {
			full, ok := msg.(*tg.Message)
			if !ok || full == nil {
				continue
			}
			result.History = append(result.History, m.cacheMessage(key, full))
		}
	default:
		return PublicChannelResult{}, errChannelRead
	}
	if len(result.History) == 0 {
		// A readable public channel with nothing in it is a different thing from
		// a refusal, and the window shows the channel rather than an error.
		return result, nil
	}
	return result, nil
}

// channelError maps a refusal onto the outcome the window has to tell apart.
func channelError(err error) error {
	switch {
	case tgerr.Is(err, "CHANNEL_PRIVATE"):
		return errChannelPrivate
	case tgerr.Is(err, "CHANNEL_INVALID", "PEER_ID_INVALID"):
		return errChannelInvalid
	default:
		return err
	}
}

func resolvedPeerChannel(resolved *tg.ContactsResolvedPeer) (*tg.Channel, bool) {
	if resolved == nil {
		return nil, false
	}
	peer, ok := resolved.Peer.(*tg.PeerChannel)
	if !ok || peer == nil || peer.ChannelID <= 0 {
		return nil, false
	}
	for _, chat := range resolved.Chats {
		if channel, ok := chat.(*tg.Channel); ok && channel != nil && channel.ID == peer.ChannelID &&
			!channel.Min && channel.AccessHash != 0 {
			return channel, true
		}
	}
	return nil, false
}

// The active conversation uses a narrowly typed history RPC. It cannot join
// a channel or send anything, and a scope retired during the read cannot
// supply rows to either the latest page or the exact linked-post path.
func readHistoryResponse(ctx context.Context, rpc historyReadRPC, req *tg.MessagesGetHistoryRequest,
	current func() bool,
) (tg.MessagesMessagesClass, error) {
	if ctx.Err() != nil || !current() {
		return nil, errStaleLinkRead
	}
	res, err := rpc.MessagesGetHistory(ctx, req)
	if ctx.Err() != nil || !current() {
		return nil, errStaleLinkRead
	}
	if err != nil {
		if _, channel := req.Peer.(*tg.InputPeerChannel); channel {
			return nil, channelError(err)
		}
		return nil, err
	}
	switch v := res.(type) {
	case *tg.MessagesChannelMessages:
		if v != nil {
			return res, nil
		}
	case *tg.MessagesMessages:
		if v != nil {
			return res, nil
		}
	case *tg.MessagesMessagesSlice:
		if v != nil {
			return res, nil
		}
	}
	return nil, errChannelRead
}

func channelKey(channel *tg.Channel) string {
	if channel == nil || channel.ID == 0 {
		return ""
	}
	key, _ := PeerKey(&tg.PeerChannel{ChannelID: channel.ID})
	return key
}
