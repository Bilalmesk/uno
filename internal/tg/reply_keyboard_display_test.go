package tg

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestReplyKeyboardDisplayIsOnlyAProjection(t *testing.T) {
	in := replyKeyboardProjection{
		State: replyKeyboardActive, AccountID: 99, BotID: 7, MessageID: 30, Date: 100, EditDate: 110,
		Rows: [][]replyKeyboardButton{{{Row: 1, Column: 2, Text: "  بحث <label>  "}}},
	}
	got, err := displayReplyKeyboard("user:7", in)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"peer":"user:7","state":"active","source":{"message_id":30,"date":100,"edit_date":110},"rows":[["  بحث \u003clabel\u003e  "]]}`
	if string(raw) != want {
		t.Fatalf("unexpected projection: %s", raw)
	}
	in.BotID = 8
	if out, err := displayReplyKeyboard("user:7", in); out != nil || err == nil {
		t.Fatalf("foreign identity: %+v %v", out, err)
	}
	for _, state := range []replyKeyboardState{replyKeyboardAbsent, replyKeyboardUnknown} {
		out, err := displayReplyKeyboard("user:7", replyKeyboardProjection{State: state, AccountID: 99, BotID: 7})
		if err != nil || out.Source != nil || !reflect.DeepEqual(out.Rows, [][]string{}) {
			t.Fatalf("non-keyboard state: %+v %v", out, err)
		}
	}
}
