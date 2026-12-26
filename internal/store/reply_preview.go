package store

import (
	"context"
	"database/sql"
	"strings"
)

// ReplyPreview is what a quote needs to draw itself before anything is asked
// for: who wrote the message being quoted and the first line of it. Both come
// from rows this device already holds.
type ReplyPreview struct {
	Name string `json:"name,omitempty"`
	Text string `json:"text,omitempty"`
	Kind string `json:"kind,omitempty"`
	Out  bool   `json:"out,omitempty"`
}

// FillReplyPreviews answers every quote in one page from the cache, in two
// reads, without asking Telegram anything.
//
// A quote shows a message the page is not currently rendering. The core holds
// that message already, so the answer travels with the page instead of being
// fetched when somebody looks at the quote - which is what made a quote ask for
// a message the app already had.
func (s *Store) FillReplyPreviews(ctx context.Context, peerKey string, msgs []Message) (map[int]ReplyPreview, error) {
	present := make(map[int]bool, len(msgs))
	for _, m := range msgs {
		present[m.MsgID] = true
	}
	wanted := make(map[int]bool, len(msgs))
	for _, m := range msgs {
		if m.ReplyTo > 0 && !present[m.ReplyTo] {
			wanted[m.ReplyTo] = true
		}
	}
	out := make(map[int]ReplyPreview, len(wanted))
	if len(wanted) == 0 {
		return out, nil
	}
	args := make([]any, 0, len(wanted)+1)
	args = append(args, peerKey)
	marks := make([]string, 0, len(wanted))
	for id := range wanted {
		marks = append(marks, "?")
		args = append(args, id)
	}
	// A message hidden on this device is hidden in a quote too. The quote prints
	// the first line of a message the page is not rendering, so without this the
	// hide would hold everywhere except the one place that repeats the text
	// somewhere else on screen.
	rows, err := s.db.QueryContext(ctx, `
SELECT msg_id, sender_key, out, text, media_kind FROM messages
WHERE peer_key = ? AND hidden = 0 AND msg_id IN (`+strings.Join(marks, ",")+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	senders := make(map[int]string, len(wanted))
	for rows.Next() {
		var id int
		var sender, text, kind string
		var isOut int
		if err := rows.Scan(&id, &sender, &isOut, &text, &kind); err != nil {
			return nil, err
		}
		senders[id] = sender
		out[id] = ReplyPreview{Text: text, Kind: kind, Out: isOut == 1}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return out, nil
	}
	// Names come from one more read, over the identities those rows named.
	keys := make([]string, 0, len(senders))
	for _, sender := range senders {
		keys = append(keys, sender)
	}
	peers, err := s.PeersByKeys(ctx, keys)
	if err != nil {
		return nil, err
	}
	for id, sender := range senders {
		preview := out[id]
		preview.Name = peers[sender].Title
		out[id] = preview
	}
	return out, nil
}

// ReplyPreviewOf answers one quote from the cache: the message this device
// holds, or nothing. It is the single-id form of FillReplyPreviews, for the
// quote whose original was not in the page it appeared on.
func (s *Store) ReplyPreviewOf(ctx context.Context, peerKey string, msgID int) (ReplyPreview, bool, error) {
	if msgID <= 0 || msgID > 1<<31-1 {
		return ReplyPreview{}, false, nil
	}
	var sender, text, kind string
	var isOut int
	err := s.db.QueryRowContext(ctx, `
SELECT sender_key, out, text, media_kind FROM messages
WHERE peer_key = ? AND hidden = 0 AND msg_id = ?`, peerKey, msgID).
		Scan(&sender, &isOut, &text, &kind)
	if err == sql.ErrNoRows {
		return ReplyPreview{}, false, nil
	}
	if err != nil {
		return ReplyPreview{}, false, err
	}
	preview := ReplyPreview{Text: text, Kind: kind, Out: isOut == 1}
	peers, err := s.PeersByKeys(ctx, []string{sender})
	if err != nil {
		return ReplyPreview{}, false, err
	}
	preview.Name = peers[sender].Title
	return preview, true, nil
}

// ReplyPreviewHidden says whether this device holds the message and hides it.
//
// A quote is not a reason to ask Telegram for a message this device took out of
// sight: the hide is the newer fact, and a fetch would answer with the line the
// hide removed. "Held and hidden" is a different question from "not held", so
// it gets its own read rather than being folded into a missing answer.
func (s *Store) ReplyPreviewHidden(ctx context.Context, peerKey string, msgID int) (bool, error) {
	if msgID <= 0 || msgID > 1<<31-1 {
		return false, nil
	}
	var hidden int
	err := s.db.QueryRowContext(ctx, `
SELECT hidden FROM messages WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID).Scan(&hidden)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return hidden == 1, nil
}
