package tg

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

var (
	errVaultSourceUnavailable = errors.New("This Vault post is no longer available. Refresh the Vault and try again.")
	errVaultSourceProtected   = errors.New("Telegram does not allow saving this Vault post.")
	errVaultSourceOffline     = errors.New("Connect to Telegram to verify this Vault download.")
	errVaultSourceIndex       = errors.New("Uno could not read the Vault index. Try again.")
	errVaultSourceVerify      = errors.New("Uno could not verify this Vault download with Telegram. Try again.")
)

// indexedVaultSource looks up one post, not a page of history. A catalogue
// record identifies the source; it does not authorize saving its contents.
func (m *Manager) indexedVaultSource(ctx context.Context, dl store.Download, api videoSaveRPC, peer tg.InputPeerClass, selfID int64) (MediaInfo, error) {
	if dl.PeerKey == "" || dl.MsgID <= 0 || selfID <= 0 || folderPeerKey(peer, selfID) != dl.PeerKey {
		return MediaInfo{}, errVaultSourceUnavailable
	}
	var documentID, size int64
	var err error
	if dl.Variant == ChatDocument {
		var info MediaInfo
		info, err = ChatFile(m.st, dl.PeerKey, dl.MsgID)
		documentID, size = info.DocID, info.Size
	} else {
		documentID, size, err = m.st.VaultDocument(dl.PeerKey, dl.MsgID, dl.Variant)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return MediaInfo{}, errVaultSourceUnavailable
	}
	if err != nil {
		return MediaInfo{}, errVaultSourceIndex
	}
	if documentID <= 0 || size <= 0 {
		return MediaInfo{}, errVaultSourceUnavailable
	}
	if (dl.FileID != 0 && dl.FileID != documentID) || (dl.Size != 0 && dl.Size != size) {
		return MediaInfo{}, errVaultSourceUnavailable
	}

	ids := []tg.InputMessageClass{&tg.InputMessageID{ID: dl.MsgID}}
	var reply tg.MessagesMessagesClass
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}, ID: ids,
		})
	case *tg.InputPeerChat, *tg.InputPeerUser:
		reply, err = api.MessagesGetMessages(ctx, ids)
	default:
		return MediaInfo{}, errVaultSourceUnavailable
	}
	if err != nil {
		return MediaInfo{}, vaultVerificationError(err)
	}
	if err := ctx.Err(); err != nil {
		return MediaInfo{}, err
	}
	messages, _, chats := unpackMessages(reply)
	for _, msg := range messages {
		if msg == nil {
			continue
		}
		key, ok := PeerKey(msg.PeerID)
		if !ok || key != dl.PeerKey || msg.ID != dl.MsgID {
			continue
		}
		if msg.Noforwards || msg.TTLPeriod != 0 {
			return MediaInfo{}, errVaultSourceProtected
		}
		media, ok := msg.Media.(*tg.MessageMediaDocument)
		if !ok || media == nil {
			return MediaInfo{}, errVaultSourceUnavailable
		}
		if media.TTLSeconds != 0 {
			return MediaInfo{}, errVaultSourceProtected
		}
		doc, ok := media.Document.(*tg.Document)
		if !ok || doc == nil || doc.ID != documentID || doc.Size != size || len(doc.FileReference) == 0 {
			return MediaInfo{}, errVaultSourceUnavailable
		}
		if err := verifyVideoChat(ctx, api, peer, chats, selfID); err != nil {
			return MediaInfo{}, vaultVerificationError(err)
		}
		return MediaInfo{Kind: "file", DocID: doc.ID, Size: doc.Size, AccessHash: doc.AccessHash,
			FileRef: base64.StdEncoding.EncodeToString(doc.FileReference), DC: doc.DCID}, nil
	}
	return MediaInfo{}, errVaultSourceUnavailable
}

func vaultVerificationError(err error) error {
	var wait *WaitError
	switch {
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return err
	case errors.Is(err, ErrVideoSaveProtected):
		return errVaultSourceProtected
	case errors.Is(err, ErrVideoSaveUnavailable), tgerr.Is(err, "CHANNEL_PRIVATE", "CHANNEL_INVALID", "MESSAGE_ID_INVALID", "CHAT_ADMIN_REQUIRED"):
		return errVaultSourceUnavailable
	case errors.As(err, &wait):
		return err
	default:
		if _, ok := tgerr.AsFloodWait(err); ok {
			return err
		}
		return errVaultSourceVerify
	}
}
