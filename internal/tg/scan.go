package tg

import (
	"context"
	"fmt"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/catalog"
)

// scanPageSize is how many messages one history read asks for. Telegram's own
// clients use 100; a bigger page is a bigger flood risk for no real gain.
const scanPageSize = 100

// ScanChannel reads a channel from its watermark and records what the captions
// say, then moves the watermark.
//
// The watermark is what makes a big channel usable: a 20,000-message channel is
// read once, and opening it again asks only for what is newer. The watermark is
// written after the rows, so a crash repeats a few messages rather than
// skipping them.
func (m *Manager) ScanChannel(ctx context.Context, peerKey string, progress func(scanned int)) (int, error) {
	state, err := m.st.ScanStateOf(peerKey)
	if err != nil {
		return 0, err
	}
	client := m.connectedClient()
	if client == nil {
		return 0, fmt.Errorf("not connected to Telegram")
	}
	ip, err := m.inputPeer(peerKey)
	if err != nil {
		return 0, err
	}

	minID := state.WatermarkID
	offsetID := 0
	newest := minID
	scanned := 0

	for {
		select {
		case <-ctx.Done():
			return scanned, ctx.Err()
		default:
		}
		res, err := client.API().MessagesGetHistory(ctx, &tg.MessagesGetHistoryRequest{
			Peer:     ip,
			OffsetID: offsetID,
			Limit:    scanPageSize,
			MinID:    minID,
		})
		if err != nil {
			// A throttle is a wait, not a failure: the watermark has not moved,
			// so the next scan picks up exactly where this one stopped.
			if wait, ok := tgerr.AsFloodWait(err); ok {
				return scanned, fmt.Errorf("Telegram is rate limiting the scan, try again in %s", wait.Round(time.Second))
			}
			return scanned, err
		}

		messages := historyMessages(res)
		if len(messages) == 0 {
			break
		}
		lastID := 0
		for _, raw := range messages {
			msg, ok := raw.(*tg.Message)
			if !ok {
				continue
			}
			if msg.ID > newest {
				newest = msg.ID
			}
			if msg.ID < lastID || lastID == 0 {
				lastID = msg.ID
			}
			name, size, fileID, hasFile := messageFile(msg)
			if !hasFile {
				continue
			}
			item, ok := catalog.Parse(msg.Message, name).VaultItemWithFile(peerKey, msg.ID, size, msg.Message, fileID)
			if !ok {
				continue
			}
			if err := m.st.PutVaultItem(item); err != nil {
				return scanned, err
			}
			scanned++
		}
		if progress != nil {
			progress(scanned)
		}
		if len(messages) < scanPageSize || lastID <= 0 {
			break
		}
		offsetID = lastID
	}

	if err := m.st.SetScanWatermark(peerKey, newest, scanned, true); err != nil {
		return scanned, err
	}
	return scanned, nil
}

// historyMessages pulls the message list out of whichever shape the server
// answered with. The interface does not carry a getter, so the three concrete
// answers are handled here.
func historyMessages(res tg.MessagesMessagesClass) []tg.MessageClass {
	switch v := res.(type) {
	case *tg.MessagesMessages:
		return v.Messages
	case *tg.MessagesMessagesSlice:
		return v.Messages
	case *tg.MessagesChannelMessages:
		return v.Messages
	}
	return nil
}

// messageFile pulls the file name and size out of a message's document, which
// is what the parser needs beside the caption.
func messageFile(msg *tg.Message) (name string, size int64, fileID int64, ok bool) {
	if msg == nil || msg.Media == nil {
		return "", 0, 0, false
	}
	media, isDoc := msg.Media.(*tg.MessageMediaDocument)
	if !isDoc {
		return "", 0, 0, false
	}
	doc, isFile := media.Document.(*tg.Document)
	if !isFile {
		return "", 0, 0, false
	}
	for _, attr := range doc.Attributes {
		if fn, isName := attr.(*tg.DocumentAttributeFilename); isName {
			name = fn.FileName
		}
	}
	return name, doc.Size, doc.ID, true
}
