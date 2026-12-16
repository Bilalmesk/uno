package tg

import (
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

// A reaction pill has to be drawable for every shape Telegram sends. A paid
// star carries a count and no emoji, and it used to be dropped, so its count
// vanished from a chat; a custom reaction carries a document id wide enough to
// lose its last digits if it travelled as a number.
func TestReactionsToJSONKeepsEveryShape(t *testing.T) {
	got := reactionsToJSON(tg.MessageReactions{
		Results: []tg.ReactionCount{
			{Reaction: &tg.ReactionEmoji{Emoticon: "\U0001F44D"}, Count: 2, ChosenOrder: 0},
			{Reaction: &tg.ReactionPaid{}, Count: 5},
			{Reaction: &tg.ReactionCustomEmoji{DocumentID: 5361600000000000001}, Count: 1, ChosenOrder: 1},
		},
	})
	var rows []map[string]any
	if err := json.Unmarshal([]byte(got), &rows); err != nil {
		t.Fatalf("reactions are not json: %v (%s)", err, got)
	}
	if len(rows) != 3 {
		t.Fatalf("want three rows, got %d: %s", len(rows), got)
	}
	if rows[0]["emoji"] != "\U0001F44D" || rows[0]["count"].(float64) != 2 {
		t.Errorf("an emoji reaction lost its emoji or count: %v", rows[0])
	}
	if rows[1]["kind"] != "paid" || rows[1]["count"].(float64) != 5 {
		t.Errorf("a paid reaction lost its kind or count: %v", rows[1])
	}
	if rows[2]["doc_id"] != "5361600000000000001" {
		t.Errorf("a custom reaction lost its document id: %v", rows[2])
	}
	if _, ok := rows[2]["emoji"]; ok {
		t.Errorf("a custom reaction must not be flattened to an emoji: %v", rows[2])
	}
}

func TestReactionsToJSONEmpty(t *testing.T) {
	if got := reactionsToJSON(tg.MessageReactions{}); got != "" {
		t.Fatalf("no reactions should be an empty string, got %q", got)
	}
}
