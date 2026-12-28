package tg

import (
	"reflect"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

func keyboardRow(buttons ...tg.KeyboardButton) tg.KeyboardButtonRow {
	return tg.KeyboardButtonRow{Buttons: buttons}
}

func keyboardText(text string) tg.KeyboardButton {
	return tg.KeyboardButton{Text: text, Type: &tg.ButtonTypeDefault{}}
}

func keyboardMessage(id int, markup tg.ReplyMarkupClass) *tg.Message {
	return &tg.Message{ID: id, Date: 100, FromID: &tg.PeerUser{UserID: 7}, PeerID: &tg.PeerUser{UserID: 7}, ReplyMarkup: markup}
}

func keyboardSnapshot(rows ...tg.MessageClass) replyKeyboardSnapshot {
	return replyKeyboardSnapshot{AccountID: 90, BotID: 7, VerifiedPrefix: true, Rows: rows}
}

func keyboardPlain(id int) *tg.Message {
	return keyboardMessage(id, &tg.ReplyKeyboardMarkup{Rows: []tg.KeyboardButtonRow{keyboardRow(keyboardText("Help"))}})
}

func TestReplyKeyboardProjection(t *testing.T) {
	k := keyboardMessage(30, &tg.ReplyKeyboardMarkup{
		Resize: true, Persistent: true, SingleUse: true,
		Rows: []tg.KeyboardButtonRow{
			keyboardRow(tg.KeyboardButton{Text: "Share phone", Type: &tg.ButtonTypeRequestPhone{}}, keyboardText("  بحث  "), keyboardText("")),
			keyboardRow(tg.KeyboardButton{Text: "Unknown"}, tg.KeyboardButton{Text: "Typed nil", Type: (*tg.ButtonTypeDefault)(nil)}),
			keyboardRow(keyboardText("Help")),
		},
	})
	k.EditDate = 120
	outgoing := keyboardMessage(50, nil)
	outgoing.Out, outgoing.FromID = true, &tg.PeerUser{UserID: 90}
	in := keyboardSnapshot(outgoing, keyboardMessage(40, &tg.ReplyInlineMarkup{}), k, keyboardPlain(10))
	got := reduceReplyKeyboard(in)
	want := replyKeyboardProjection{
		State: replyKeyboardActive, AccountID: 90, BotID: 7, MessageID: 30, Date: 100, EditDate: 120,
		Resize: true, Persistent: true, SingleUse: true,
		Rows: [][]replyKeyboardButton{{{Row: 0, Column: 1, Text: "  بحث  "}}, {{Row: 2, Column: 0, Text: "Help"}}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("projection: got %#v want %#v", got, want)
	}
	// Identity and revision are carried, not inferred from bare equal IDs.
	in.AccountID = 91
	outgoing.FromID = &tg.PeerUser{UserID: 91}
	got = reduceReplyKeyboard(in)
	if got.State != replyKeyboardActive || got.AccountID != 91 || got.MessageID != 30 {
		t.Fatalf("second synthetic account: %#v", got)
	}
	k.ReplyMarkup = &tg.ReplyKeyboardHide{}
	k.EditDate = 121
	got = reduceReplyKeyboard(in)
	if got.State != replyKeyboardHidden || got.EditDate != 121 || len(got.Rows) != 0 {
		t.Fatalf("edited source: %#v", got)
	}
}

func TestReplyKeyboardNewestBarrier(t *testing.T) {
	for _, tc := range []struct {
		name   string
		markup tg.ReplyMarkupClass
		want   replyKeyboardState
	}{
		{"hide", &tg.ReplyKeyboardHide{}, replyKeyboardHidden},
		{"selective hide", &tg.ReplyKeyboardHide{Selective: true}, replyKeyboardUnsupported},
		{"force", &tg.ReplyKeyboardMarkup{ForceReply: true}, replyKeyboardForce},
		{"inline force", &tg.ReplyInlineMarkup{ForceReply: true}, replyKeyboardForce},
		{"selective", &tg.ReplyKeyboardMarkup{Selective: true, Rows: []tg.KeyboardButtonRow{keyboardRow(keyboardText("Help"))}}, replyKeyboardUnsupported},
		{"unsupported", &tg.ReplyKeyboardMarkup{Rows: []tg.KeyboardButtonRow{keyboardRow(tg.KeyboardButton{Text: "Share", Type: &tg.ButtonTypeRequestPhone{}})}}, replyKeyboardUnsupported},
		{"empty", &tg.ReplyKeyboardMarkup{}, replyKeyboardUnsupported},
		{"nil keyboard", (*tg.ReplyKeyboardMarkup)(nil), replyKeyboardUnknown},
		{"nil hide", (*tg.ReplyKeyboardHide)(nil), replyKeyboardUnknown},
		{"nil inline", (*tg.ReplyInlineMarkup)(nil), replyKeyboardUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := reduceReplyKeyboard(keyboardSnapshot(keyboardMessage(30, tc.markup), keyboardPlain(10)))
			if got.State != tc.want || len(got.Rows) != 0 || (tc.want != replyKeyboardUnknown && got.MessageID != 30) {
				t.Fatalf("newest barrier: %#v", got)
			}
		})
	}
}

func TestReplyKeyboardUnverifiedOrMalformedPrefix(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*replyKeyboardSnapshot, *tg.Message)
	}{
		{"unverified", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.VerifiedPrefix = false }},
		{"invalid account", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.AccountID = 0 }},
		{"self", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.AccountID = s.BotID }},
		{"foreign peer", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.PeerID = &tg.PeerUser{UserID: 8} }},
		{"foreign sender", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.FromID = &tg.PeerUser{UserID: 8} }},
		{"missing sender", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.FromID = nil }},
		{"wrong kind same id", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.PeerID = &tg.PeerChannel{ChannelID: 7} }},
		{"zero message", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.ID = 0 }},
		{"duplicate", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.Rows = append(s.Rows, keyboardPlain(10)) }},
		{"ascending", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.Rows = append(s.Rows, keyboardPlain(20)) }},
		{"placeholder", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.Rows = append(s.Rows, &tg.MessageEmpty{ID: 5}) }},
		{"nil", func(s *replyKeyboardSnapshot, _ *tg.Message) { s.Rows = append(s.Rows, (*tg.Message)(nil)) }},
		{"outgoing markup", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.Out, m.FromID = true, &tg.PeerUser{UserID: 90} }},
		{"forwarded", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.FwdFrom.Date = 10 }},
		{"inline bot", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.ViaBotID = 7 }},
		{"message ttl", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.TTLPeriod = 30 }},
		{"media ttl", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.Media = &tg.MessageMediaPhoto{TTLSeconds: 30} }},
		{"legacy", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.Legacy = true }},
		{"edit before source", func(_ *replyKeyboardSnapshot, m *tg.Message) { m.EditDate = 99 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := keyboardPlain(30)
			in := keyboardSnapshot(m, keyboardPlain(10))
			tc.change(&in, m)
			got := reduceReplyKeyboard(in)
			if got.State != replyKeyboardUnknown || len(got.Rows) != 0 || got.MessageID != 0 {
				t.Fatalf("accepted ambiguous prefix: %#v", got)
			}
		})
	}
}

func TestReplyKeyboardBoundsAndAbsence(t *testing.T) {
	plain := keyboardSnapshot(keyboardMessage(50, nil), keyboardMessage(10, &tg.ReplyInlineMarkup{}))
	if got := reduceReplyKeyboard(plain); got.State != replyKeyboardUnknown {
		t.Fatalf("bounded prefix without keyboard: %#v", got)
	}
	plain.Exhausted = true
	if got := reduceReplyKeyboard(plain); got.State != replyKeyboardAbsent {
		t.Fatalf("exhausted prefix without keyboard: %#v", got)
	}
	for name, rows := range map[string][]tg.KeyboardButtonRow{
		"too many rows":    make([]tg.KeyboardButtonRow, 13),
		"too many columns": {keyboardRow(make([]tg.KeyboardButton, 13)...)},
		"invalid text":     {keyboardRow(keyboardText(" "), keyboardText(strings.Repeat("a", 513)), keyboardText("a\u202e"), keyboardText("a\n"), keyboardText("\xff"))},
	} {
		t.Run(name, func(t *testing.T) {
			got := reduceReplyKeyboard(keyboardSnapshot(keyboardMessage(30, &tg.ReplyKeyboardMarkup{Rows: rows}), keyboardPlain(10)))
			if got.State != replyKeyboardUnsupported || len(got.Rows) != 0 {
				t.Fatalf("bounds resurrected old keyboard: %#v", got)
			}
		})
	}
	var rows []tg.MessageClass
	for id := 101; id > 0; id-- {
		rows = append(rows, keyboardPlain(id))
	}
	if got := reduceReplyKeyboard(keyboardSnapshot(rows...)); got.State != replyKeyboardUnknown {
		t.Fatalf("oversized prefix: %#v", got)
	}
}

func TestReplyKeyboardUnsupportedTypesAndTotalLimit(t *testing.T) {
	buttons := []tg.KeyboardButton{
		{Text: "Location", Type: &tg.ButtonTypeRequestGeoLocation{}},
		{Text: "Poll", Type: &tg.ButtonTypeRequestPoll{}},
		{Text: "Peer", Type: &tg.ButtonTypeRequestPeer{}},
		{Text: "Web app", Type: &tg.ButtonTypeSimpleWebView{}},
		{Text: "Box", Type: &tg.ButtonTypeBox{}},
	}
	got := reduceReplyKeyboard(keyboardSnapshot(keyboardMessage(30, &tg.ReplyKeyboardMarkup{Rows: []tg.KeyboardButtonRow{keyboardRow(buttons...)}}), keyboardPlain(10)))
	if got.State != replyKeyboardUnsupported || len(got.Rows) != 0 {
		t.Fatalf("unsupported type coerced: %#v", got)
	}
	var rows []tg.KeyboardButtonRow
	for i := 0; i < 6; i++ {
		var row []tg.KeyboardButton
		for j := 0; j < 12; j++ {
			row = append(row, keyboardText("Help"))
		}
		rows = append(rows, keyboardRow(row...))
	}
	got = reduceReplyKeyboard(keyboardSnapshot(keyboardMessage(30, &tg.ReplyKeyboardMarkup{Rows: rows}), keyboardPlain(10)))
	if got.State != replyKeyboardUnsupported || len(got.Rows) != 0 {
		t.Fatalf("keyboard total limit: %#v", got)
	}
}
