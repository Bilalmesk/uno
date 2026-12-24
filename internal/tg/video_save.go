package tg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/download"
	"uno/internal/nativeexport"
)

var (
	ErrVideoSaveUnavailable = errors.New("That video is no longer available to save.")
	ErrVideoSaveProtected   = errors.New("Telegram does not allow saving this video.")
	ErrVideoSaveOffline     = errors.New("Connect to Telegram to verify that this video can be saved.")
)

type videoSaveRPC interface {
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
	ChannelsGetMessages(context.Context, *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error)
	MessagesGetMessages(context.Context, []tg.InputMessageClass) (tg.MessagesMessagesClass, error)
	MessagesGetChats(context.Context, []int64) (tg.MessagesChatsClass, error)
	ChannelsGetChannels(context.Context, []tg.InputChannelClass) (tg.MessagesChatsClass, error)
}

func (m *Manager) SaveVideo(ctx context.Context, peerKey string, id int, target nativeexport.VideoTarget) error {
	cached, err := m.st.GetMessage(peerKey, id)
	var prior MediaInfo
	if err != nil || cached.Deleted || cached.TTL > 0 || cached.MediaKind != "video" ||
		json.Unmarshal([]byte(cached.MediaJSON), &prior) != nil || prior.DocID <= 0 {
		return ErrVideoSaveUnavailable
	}
	peer, err := m.inputPeer(peerKey)
	if err != nil || folderPeerKey(peer, 0) != peerKey {
		return ErrVideoSaveUnavailable
	}
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady && m.self != nil
	m.mu.Unlock()
	if client == nil || !ready {
		return ErrVideoSaveOffline
	}
	info, err := exactSavableVideo(ctx, client.API(), peer, peerKey, id, prior.DocID, self.ID)
	if err != nil {
		return err
	}
	location, err := fileLocation(info, false)
	if err != nil {
		return ErrVideoSaveUnavailable
	}
	stillCurrent := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self && m.state == StateReady
	}
	if !stillCurrent() {
		return ErrVideoSaveOffline
	}
	fetch := func(ctx context.Context, out *os.File) error {
		_, err := client.Download(location).WithSize(info.Size).
			WithThreads(download.Parallel(info.Size, download.MaxParallel)).Parallel(ctx, out)
		if err != nil {
			return errors.New("Uno could not finish downloading this video. No file was saved.")
		}
		if !stillCurrent() {
			return ErrVideoSaveOffline
		}
		return nil
	}
	if !target.Automatic {
		return nativeexport.WriteVideo(ctx, target.Path, info.Size, fetch)
	}
	return nativeexport.WriteAutomaticVideo(ctx, target.Path, automaticVideoName(info, peerKey, id, self.ID), info.Size, fetch)
}

// Automatic export names the file what the video is called. It does not use the
// renderer's suggested extension, and it never calls the file "video": a folder
// of files called video.mp4 is a folder a person cannot use. A document that
// arrived with no usable name - or with one of the placeholders a chat client
// gives an unnamed video - is named from its own identity instead, so two
// different unnamed videos never collide.
func automaticVideoName(info MediaInfo, key string, id int, account int64) string {
	ext := strings.ToLower(filepath.Ext(info.Name))
	switch ext {
	case ".mp4", ".mkv", ".webm", ".mov", ".avi", ".mpeg", ".mpg", ".m4v", ".3gp", ".ts":
	default:
		switch strings.ToLower(info.Mime) {
		case "video/mp4":
			ext = ".mp4"
		case "video/webm":
			ext = ".webm"
		case "video/x-matroska":
			ext = ".mkv"
		case "video/quicktime":
			ext = ".mov"
		case "video/x-msvideo", "video/avi":
			ext = ".avi"
		case "video/mpeg":
			ext = ".mpeg"
		case "video/mp2t":
			ext = ".ts"
		case "video/3gpp":
			ext = ".3gp"
		default:
			return ""
		}
	}
	identity := fmt.Sprintf("%d:%s:%d:%d", account, key, id, info.DocID)
	arriving := strings.TrimSpace(info.Name)
	// A name with a separator in it is not a name, it is a path someone else
	// wrote. Only a plain file name is kept; anything else is treated as
	// unnamed and named from the document's own identity.
	if strings.ContainsAny(arriving, "/\\") || arriving == "." || arriving == ".." {
		arriving = ""
	}
	// An extension the client refuses to save is not a name to keep: take the
	// part of the name in front of it and give it the extension the bytes are.
	if arriving != "" && !strings.EqualFold(filepath.Ext(arriving), ext) {
		arriving = strings.TrimSuffix(arriving, filepath.Ext(arriving))
	}
	return download.PlainName(arriving, identity, ext)
}

func exactSavableVideo(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, key string, id int, documentID, selfID int64) (MediaInfo, error) {
	ids := []tg.InputMessageClass{&tg.InputMessageID{ID: id}}
	var reply tg.MessagesMessagesClass
	var err error
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}, ID: ids,
		})
	default:
		reply, err = api.MessagesGetMessages(ctx, ids)
	}
	if err != nil {
		return MediaInfo{}, humanError(err)
	}
	messages, _, chats := unpackMessages(reply)
	for _, msg := range messages {
		actual, ok := PeerKey(msg.PeerID)
		if !ok || actual != key || msg.ID != id {
			continue
		}
		// The same policy every other export path asks, so a message that
		// cannot be copied cannot be saved either, for the same reasons - and
		// in the order this path has always asked it: what the message itself
		// says, then the shape of the media, then the media's timer, then the
		// document's own identity, and only then the chat's proof. The order is
		// part of what the save tests pin: a document that was replaced is
		// refused for that reason, not for whatever the chat would have said.
		if err := messageFlagProtection(msg); err != nil {
			return MediaInfo{}, err
		}
		media, ok := msg.Media.(*tg.MessageMediaDocument)
		if !ok || media == nil {
			return MediaInfo{}, ErrVideoSaveUnavailable
		}
		if err := mediaTimerProtection(msg.Media); err != nil {
			return MediaInfo{}, err
		}
		kind, info := mediaFromTG(msg.Media)
		if kind != "video" || info.Size <= 0 || documentID != info.DocID {
			return MediaInfo{}, ErrVideoSaveUnavailable
		}
		if err := verifyVideoChat(ctx, api, peer, chats, selfID); err != nil {
			return MediaInfo{}, err
		}
		return info, nil
	}
	return MediaInfo{}, ErrVideoSaveUnavailable
}

func verifyVideoChat(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, recent []tg.ChatClass, selfID int64) error {
	var chatID int64
	var group bool
	var channel tg.InputChannelClass
	switch p := peer.(type) {
	case *tg.InputPeerUser:
		if p == nil || p.UserID <= 0 {
			return ErrVideoSaveUnavailable
		}
		// Saved Messages belongs to the verified account rather than a
		// private dialog with another user. Message-level checks still apply.
		if p.UserID == selfID {
			return nil
		}
		// Telegram puts private-dialog protection on userFull, not on its
		// individual messages: https://core.telegram.org/api/content-protection#for-users
		full, err := api.UsersGetFullUser(ctx, &tg.InputUser{UserID: p.UserID, AccessHash: p.AccessHash})
		if err := ctx.Err(); err != nil {
			return err
		}
		if err != nil || full == nil || full.FullUser.ID != p.UserID {
			return ErrVideoSaveUnavailable
		}
		if full.FullUser.NoforwardsMyEnabled || full.FullUser.NoforwardsPeerEnabled {
			return ErrVideoSaveProtected
		}
		return nil
	case *tg.InputPeerChat:
		chatID, group = p.ChatID, true
	case *tg.InputPeerChannel:
		chatID, channel = p.ChannelID, &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}
	default:
		return ErrVideoSaveUnavailable
	}
	check := func(chats []tg.ChatClass) (bool, error) {
		for _, raw := range chats {
			switch c := raw.(type) {
			case *tg.Chat:
				if !group || c.ID != chatID {
					continue
				}
				if c.Noforwards {
					return true, ErrVideoSaveProtected
				}
				return true, nil
			case *tg.Channel:
				if group || c.ID != chatID {
					continue
				}
				if c.Noforwards {
					return true, ErrVideoSaveProtected
				}
				if !c.Min {
					return true, nil
				}
			}
		}
		return false, nil
	}
	if found, err := check(recent); found {
		return err
	}
	var reply tg.MessagesChatsClass
	var err error
	if group {
		reply, err = api.MessagesGetChats(ctx, []int64{chatID})
	} else {
		reply, err = api.ChannelsGetChannels(ctx, []tg.InputChannelClass{channel})
	}
	if err != nil {
		return humanError(err)
	}
	if reply != nil {
		if found, err := check(reply.GetChats()); found {
			return err
		}
	}
	return ErrVideoSaveUnavailable
}
