package tg

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gotd/td/tg"
)

const (
	replyKeyboardHistoryLimit = 100
	replyKeyboardRowLimit     = 12
	replyKeyboardColumnLimit  = 12
	replyKeyboardButtonLimit  = 64
	replyKeyboardTextLimit    = 512
)

type replyKeyboardState string

const (
	replyKeyboardUnknown     replyKeyboardState = "unknown"
	replyKeyboardAbsent      replyKeyboardState = "absent"
	replyKeyboardActive      replyKeyboardState = "active"
	replyKeyboardHidden      replyKeyboardState = "hidden"
	replyKeyboardForce       replyKeyboardState = "force_reply"
	replyKeyboardUnsupported replyKeyboardState = "unsupported"
)

// VerifiedPrefix is an external prerequisite, not established here. The
// caller must obtain a fresh newest-first, exact direct-bot history response,
// prove no omitted rows before its last row, verify the live bot identity, and
// retain the current account/session lease throughout. Numeric ID gaps are not
// evidence of missing rows in a Telegram dialog. Exhausted additionally means
// the prefix covers the whole history. Never pass cached or retained rows.
type replyKeyboardSnapshot struct {
	AccountID      int64
	BotID          int64
	VerifiedPrefix bool
	Exhausted      bool
	Rows           []tg.MessageClass
}

type replyKeyboardButton struct {
	Row, Column int
	Text        string
}

type replyKeyboardProjection struct {
	State                     replyKeyboardState
	AccountID, BotID          int64
	MessageID, Date, EditDate int
	Resize, SingleUse         bool
	Persistent, Selective     bool
	Rows                      [][]replyKeyboardButton
}

// Display projection only. A later action must verify the exact current
// source, button, session and explicit intent independently.
func reduceReplyKeyboard(in replyKeyboardSnapshot) replyKeyboardProjection {
	unknown := replyKeyboardProjection{State: replyKeyboardUnknown}
	if !in.VerifiedPrefix || in.AccountID <= 0 || in.BotID <= 0 || in.AccountID == in.BotID ||
		len(in.Rows) > replyKeyboardHistoryLimit {
		return unknown
	}
	previous := 0
	for _, raw := range in.Rows {
		m, ok := raw.(*tg.Message)
		if !ok || m == nil || m.ID <= 0 || m.Date <= 0 || m.EditDate < 0 ||
			(m.EditDate != 0 && m.EditDate < m.Date) || (previous != 0 && m.ID >= previous) ||
			!replyKeyboardPeer(m.PeerID, in.BotID) || m.Legacy || m.FromScheduled ||
			m.VideoProcessingPending || m.Post || m.SavedPeerID != nil {
			return unknown
		}
		previous = m.ID
		if m.Out {
			if m.FromID != nil && !replyKeyboardPeer(m.FromID, in.AccountID) {
				return unknown
			}
		} else if m.FromID != nil && !replyKeyboardPeer(m.FromID, in.BotID) {
			return unknown
		}
	}
	for _, raw := range in.Rows {
		m := raw.(*tg.Message)
		if m.ReplyMarkup == nil {
			continue
		}
		if inline, ok := m.ReplyMarkup.(*tg.ReplyInlineMarkup); ok && inline != nil && !inline.ForceReply {
			continue
		}
		if m.Out || !replyKeyboardPeer(m.FromID, in.BotID) || !m.FwdFrom.Zero() ||
			m.ViaBotID != 0 || m.ViaBusinessBotID != 0 || m.GuestchatViaFrom != nil ||
			m.TTLPeriod != 0 || ttlOf(m.Media) != 0 || len(m.RestrictionReason) != 0 {
			return unknown
		}
		out := replyKeyboardProjection{
			State: replyKeyboardUnsupported, AccountID: in.AccountID, BotID: in.BotID,
			MessageID: m.ID, Date: m.Date, EditDate: m.EditDate,
		}
		switch k := m.ReplyMarkup.(type) {
		case *tg.ReplyKeyboardHide:
			if k == nil {
				return unknown
			}
			out.Selective = k.Selective
			if !k.Selective {
				out.State = replyKeyboardHidden
			}
		case *tg.ReplyInlineMarkup:
			if k == nil {
				return unknown
			}
			out.State = replyKeyboardForce
		case *tg.ReplyKeyboardMarkup:
			if k == nil {
				return unknown
			}
			out.Resize, out.SingleUse, out.Persistent, out.Selective = k.Resize, k.SingleUse, k.Persistent, k.Selective
			if k.Selective {
				return out
			}
			if k.ForceReply {
				out.State = replyKeyboardForce
				return out
			}
			out.Rows = projectReplyKeyboardRows(k.Rows)
			if len(out.Rows) > 0 {
				out.State = replyKeyboardActive
			}
		}
		// Never look through a newer barrier to resurrect an older keyboard.
		return out
	}
	if in.Exhausted {
		return replyKeyboardProjection{State: replyKeyboardAbsent, AccountID: in.AccountID, BotID: in.BotID}
	}
	return unknown
}

func replyKeyboardPeer(peer tg.PeerClass, id int64) bool {
	u, ok := peer.(*tg.PeerUser)
	return ok && u != nil && u.UserID == id
}

func projectReplyKeyboardRows(raw []tg.KeyboardButtonRow) [][]replyKeyboardButton {
	if len(raw) > replyKeyboardRowLimit {
		return nil
	}
	total := 0
	for _, row := range raw {
		total += len(row.Buttons)
		if len(row.Buttons) > replyKeyboardColumnLimit || total > replyKeyboardButtonLimit {
			return nil
		}
	}
	var rows [][]replyKeyboardButton
	for ri, row := range raw {
		var supported []replyKeyboardButton
		for ci, b := range row.Buttons {
			// Other button types are never coerced to plain text.
			plain, ok := b.Type.(*tg.ButtonTypeDefault)
			if !ok || plain == nil || !validReplyKeyboardText(b.Text) {
				continue
			}
			supported = append(supported, replyKeyboardButton{Row: ri, Column: ci, Text: b.Text})
		}
		if len(supported) != 0 {
			rows = append(rows, supported)
		}
	}
	return rows
}

func validReplyKeyboardText(s string) bool {
	if len(s) == 0 || len(s) > replyKeyboardTextLimit || !utf8.ValidString(s) || strings.TrimSpace(s) == "" {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return false
		}
	}
	return true
}
