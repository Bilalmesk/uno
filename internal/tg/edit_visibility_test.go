package tg

import (
	"testing"

	wire "github.com/gotd/td/tg"
)

func TestMessageForCacheCarriesTelegramEditVisibility(t *testing.T) {
	m := &Manager{}
	for _, hide := range []bool{false, true} {
		got := m.messageForCache("user:4", &wire.Message{ID: 17, Date: 100, EditDate: 120, EditHide: hide})
		if got.EditTS != 120 || got.EditHide == nil || *got.EditHide != hide {
			t.Fatalf("cached edit visibility differs from Telegram flag: %+v", got)
		}
	}
	got := m.messageForCache("user:4", &wire.Message{ID: 17, Date: 100})
	if got.EditHide != nil || got.EditTS != 0 {
		t.Fatalf("inferred an edit where there was none: %+v", got)
	}
}
