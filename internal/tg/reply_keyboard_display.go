package tg

import (
	"context"
	"strconv"
)

// ChatReplyKeyboard is a read-only display projection. It intentionally has
// no account ID, access hash, button coordinates, launch URL or action proof.
type ChatReplyKeyboard struct {
	Peer   string                   `json:"peer"`
	State  string                   `json:"state"`
	Source *ChatReplyKeyboardSource `json:"source,omitempty"`
	Rows   [][]string               `json:"rows"`
}

type ChatReplyKeyboardSource struct {
	MessageID int `json:"message_id"`
	Date      int `json:"date"`
	EditDate  int `json:"edit_date"`
}

func (m *Manager) ReplyKeyboard(ctx context.Context, key string) (*ChatReplyKeyboard, error) {
	got, err := m.readFreshReplyKeyboard(ctx, key)
	if err != nil || ctx.Err() != nil {
		return nil, errReplyKeyboardUnavailable
	}
	return displayReplyKeyboard(key, got)
}

func displayReplyKeyboard(key string, got replyKeyboardProjection) (*ChatReplyKeyboard, error) {
	out := &ChatReplyKeyboard{Peer: key, State: string(got.State), Rows: make([][]string, 0)}
	if got.State != replyKeyboardUnknown && (got.BotID <= 0 || got.AccountID <= 0 ||
		got.AccountID == got.BotID || key != "user:"+strconv.FormatInt(got.BotID, 10)) {
		return nil, errReplyKeyboardUnavailable
	}
	if got.MessageID != 0 {
		out.Source = &ChatReplyKeyboardSource{MessageID: got.MessageID, Date: got.Date, EditDate: got.EditDate}
	}
	for _, row := range got.Rows {
		var labels []string
		for _, b := range row {
			labels = append(labels, b.Text)
		}
		out.Rows = append(out.Rows, labels)
	}
	if !out.ValidFor(key) {
		return nil, errReplyKeyboardUnavailable
	}
	return out, nil
}

// ValidFor checks the narrow projection at the HTTP boundary as well as the
// internal conversion. A label is never a command or an action token.
func (v *ChatReplyKeyboard) ValidFor(key string) bool {
	if v == nil || v.Peer != key || len(v.Rows) > replyKeyboardRowLimit {
		return false
	}
	switch v.State {
	case "unknown", "absent":
		return v.Source == nil && len(v.Rows) == 0
	case "hidden", "force_reply", "unsupported", "active":
		if v.Source == nil || v.Source.MessageID <= 0 || v.Source.Date <= 0 ||
			v.Source.EditDate < 0 || (v.Source.EditDate != 0 && v.Source.EditDate < v.Source.Date) {
			return false
		}
	default:
		return false
	}
	if v.State != "active" {
		return len(v.Rows) == 0
	}
	total := 0
	for _, row := range v.Rows {
		total += len(row)
		if len(row) == 0 || len(row) > replyKeyboardColumnLimit || total > replyKeyboardButtonLimit {
			return false
		}
		for _, label := range row {
			if !validReplyKeyboardText(label) {
				return false
			}
		}
	}
	return total > 0
}
