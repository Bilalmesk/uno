package tg

import (
	"context"
	"encoding/json"
)

// Local premium: a look, nothing more.
//
// Telegram's API terms, section 1.4 (core.telegram.org/api/terms), forbid
// interfering with basic functionality and misrepresenting the service. A client
// that draws premium badges and calls itself premium while paying nothing is
// presenting a state the account does not have, so this stays strictly local:
//
//   - nothing is sent to Telegram, and no field on the account is touched;
//   - it does not raise any limit. A larger upload still fails on the server, and
//     premium media and stickers still come back as what a free account may see;
//   - what it changes is what Uno draws: a badge beside your own name, and the
//     premium-only controls stay visibly unavailable instead of pretending.
//
// The setting says all of this in the app, in the same words.
const premiumKey = "premium.v1"

// PremiumSettings is the local premium look.
type PremiumSettings struct {
	Enabled bool `json:"enabled"`
}

// Premium returns the current setting. Off unless it has been turned on.
func (m *Manager) Premium() PremiumSettings {
	var p PremiumSettings
	if m.st == nil {
		return p
	}
	if raw, ok := m.st.GetKV(premiumKey); ok && raw != "" {
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			return PremiumSettings{}
		}
	}
	return p
}

// SetPremium stores the look. It never talks to Telegram: there is no client
// call in this function on purpose, and a test asserts it works with no
// connection at all.
func (m *Manager) SetPremium(ctx context.Context, p PremiumSettings) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if err := m.st.PutKV(premiumKey, string(raw)); err != nil {
		return err
	}
	m.hub.Publish(Event{Type: "premium", Data: p})
	return nil
}
