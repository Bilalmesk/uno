package tg

import (
	"context"
	"encoding/json"

	"uno/internal/diag"
)

// Ghost mode: three switches, all off by default, kept per account in the
// local store.
//
// This is a client that deliberately does not do some of the things Telegram's
// own clients do. Telegram's API terms, section 1.4 (core.telegram.org/api/terms),
// forbid interfering with basic functionality and name this directly: hiding
// last seen and online status, tampering with read statuses ("e.g. implementing
// a ghost mode") and preventing typing statuses from being sent. Telegram can
// act against an account that does it. The setting says so in plain words and
// the risk is the user's, which is why nothing here is on until it is chosen.
//
// What the switches cannot do is as important as what they do:
//   - Hide online: Uno never sends "online" and sends "offline" when this is on.
//     Telegram can still show you as online for a short time after other
//     activity, sending a message in particular. Nothing here can stop that.
//   - Hide read: Uno does not tell Telegram a chat was read. It still marks the
//     chat read on this machine, so on every other device and for the other
//     person it stays unread. The other side can also infer that you saw a
//     message from what you do next.
//   - Hide typing: Uno does not send the typing action.
const ghostKey = "ghost.v1"

// GhostSettings is what the three switches are set to.
type GhostSettings struct {
	HideOnline bool `json:"hide_online"`
	HideRead   bool `json:"hide_read"`
	HideTyping bool `json:"hide_typing"`
}

// Ghost returns the current switches. An unreadable value is treated as all
// off, because the safe default is the ordinary client.
func (m *Manager) Ghost() GhostSettings {
	var g GhostSettings
	if m.st == nil {
		return g
	}
	if raw, ok := m.st.GetKV(ghostKey); ok && raw != "" {
		if err := json.Unmarshal([]byte(raw), &g); err != nil {
			return GhostSettings{}
		}
	}
	return g
}

// SetGhost stores the switches and applies the online one right away.
func (m *Manager) SetGhost(ctx context.Context, g GhostSettings) error {
	raw, err := json.Marshal(g)
	if err != nil {
		return err
	}
	if err := m.st.PutKV(ghostKey, string(raw)); err != nil {
		return err
	}
	m.applyGhostOnline(ctx)
	m.hub.Publish(Event{Type: "ghost", Data: g})
	return nil
}

// applyGhostOnline sends "offline" when hiding online is on. It sends nothing
// when it is off: Uno never reports online on its own, so there is nothing to
// undo, and a client that starts claiming online status because a switch was
// turned off would be a different feature.
func (m *Manager) applyGhostOnline(ctx context.Context) {
	if !m.Ghost().HideOnline || m.client == nil {
		return
	}
	if _, err := m.client.API().AccountUpdateStatus(ctx, true); err != nil {
		diag.LogError("uno: could not set the status to offline", err)
	}
}
