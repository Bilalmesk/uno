package tg

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/catalog"
)

// scanPageSize is how many messages one history read asks for. Telegram's own
// clients use 100; a bigger page is a bigger flood risk for no real gain.
const scanPageSize = 100

// scanPace is the gap between pages. Telegram's own clients do not fire history
// reads back to back, and neither does this one.
const scanPace = 250 * time.Millisecond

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
	fetch := func(ctx context.Context, offsetID, minID int) ([]*tg.Message, error) {
		res, err := client.API().MessagesGetHistory(ctx, &tg.MessagesGetHistoryRequest{
			Peer:     ip,
			OffsetID: offsetID,
			Limit:    scanPageSize,
			MinID:    minID,
		})
		if err != nil {
			return nil, err
		}
		return historyMessages(res), nil
	}
	return m.scanPages(ctx, peerKey, state.WatermarkID, fetch, progress)
}

// scanPages walks a channel one page at a time, pacing itself and waiting out a
// throttle instead of failing.
//
// This is the path that gets an account throttled if it is wrong: a 20,000
// message channel is two hundred requests, and firing them back to back is how
// a client earns a FLOOD_WAIT. So it sends one request at a time, pauses between
// pages, and on a throttle it waits on the shared gate and retries the same
// page rather than throwing the scan away. The gate's not-before time is kept in
// the store by the caller, so a restart does not start hammering again.
func (m *Manager) scanPages(ctx context.Context, peerKey string, watermark int, fetch func(context.Context, int, int) ([]*tg.Message, error), progress func(scanned int)) (int, error) {
	minID := watermark
	offsetID := 0
	newest := watermark
	scanned := 0

	for {
		select {
		case <-ctx.Done():
			return scanned, ctx.Err()
		default:
		}

		if !m.gate.Wait(func() bool { return ctx.Err() != nil }) {
			return scanned, ctx.Err()
		}

		messages, err := fetch(ctx, offsetID, minID)
		if err != nil {
			if wait, isFlood := tgerr.AsFloodWait(err); isFlood {
				m.gate.Note(wait, "scan flood wait")
				until, _ := m.gate.Until()
				_ = m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
				// Same page, after the pause. Losing the scan here would mean
				// starting the whole channel again.
				continue
			}
			return scanned, err
		}
		if len(messages) == 0 {
			break
		}
		lastID := 0
		for _, msg := range messages {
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

		// One request at a time, with a gap. The gap is small because the gate
		// does the real work when Telegram complains, but it keeps a big channel
		// from arriving as a burst.
		select {
		case <-ctx.Done():
			return scanned, ctx.Err()
		case <-time.After(scanPace):
		}
	}

	if err := m.st.SetScanWatermark(peerKey, newest, scanned, true); err != nil {
		return scanned, err
	}
	return scanned, nil
}

// historyMessages pulls the message list out of whichever shape the server
// answered with.
func historyMessages(res tg.MessagesMessagesClass) []*tg.Message {
	var raw []tg.MessageClass
	switch v := res.(type) {
	case *tg.MessagesMessages:
		raw = v.Messages
	case *tg.MessagesMessagesSlice:
		raw = v.Messages
	case *tg.MessagesChannelMessages:
		raw = v.Messages
	}
	out := make([]*tg.Message, 0, len(raw))
	for _, m := range raw {
		if msg, ok := m.(*tg.Message); ok {
			out = append(out, msg)
		}
	}
	return out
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
