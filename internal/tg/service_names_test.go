package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

// Common Telegram service actions that used to fall to "other" ("A service
// message.") now have their own short names so the card can say what happened.
func TestServiceNameCoversCommonActions(t *testing.T) {
	cases := []struct {
		action tg.MessageActionClass
		want   string
	}{
		{&tg.MessageActionSetMessagesTTL{Period: 3600}, "ttlchanged"},
		{&tg.MessageActionScreenshotTaken{}, "screenshot"},
		{&tg.MessageActionGameScore{GameID: 1, Score: 10}, "gamescore"},
		{&tg.MessageActionChatCreate{Title: "New group"}, "created"},
		{&tg.MessageActionChannelCreate{Title: "New channel"}, "created"},
		{&tg.MessageActionContactSignUp{}, "signedup"},
		{&tg.MessageActionHistoryClear{}, "historycleared"},
		{&tg.MessageActionPaymentSent{Currency: "USD", TotalAmount: 100}, "payment"},
		{&tg.MessageActionPaymentSentMe{Currency: "USD", TotalAmount: 100}, "payment"},
		{&tg.MessageActionGeoProximityReached{}, "proximity"},
		{&tg.MessageActionBotAllowed{}, "botallowed"},
		{&tg.MessageActionTopicCreate{Title: "Topic"}, "topic"},
		{&tg.MessageActionTopicEdit{Title: "Topic"}, "topic"},
		// Existing mappings stay.
		{&tg.MessageActionPinMessage{}, "pinned"},
		{&tg.MessageActionChatDeleteUser{UserID: 5}, "left"},
		// An action this build does not name keeps the generic bucket.
		{&tg.MessageActionEmpty{}, "other"},
	}
	for _, c := range cases {
		if got := serviceName(c.action); got != c.want {
			t.Errorf("serviceName(%T) = %q, want %q", c.action, got, c.want)
		}
	}
}
