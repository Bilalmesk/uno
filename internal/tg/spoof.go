package tg

import (
	"encoding/json"
	"errors"

	"github.com/gotd/td/telegram"
)

// The client string: what Telegram is told about the app that connected.
//
// Every MTProto session opens with an initConnection call that names the device
// model, the system version and the app version. Telegram records those against
// the session and shows them in Settings -> Devices on every client, so this is
// the one setting in Uno that changes what Telegram is told about Uno itself
// rather than what Uno does with a chat.
//
// Two things it cannot do, and both are worth saying plainly. It applies at the
// next connection, because the string is sent once when the client connects and
// never again for the life of that connection. And it changes the label only:
// Telegram still identifies the application by the api_id it was built with, so
// a session that says Android is still a session from this app, and the device
// list is the place where that shows.
//
// Off by default, like every other extra: an ordinary install tells Telegram it
// is Uno.
const clientIdentityKey = "client.identity.v1"

// ClientIdentity is the switch behind "Spoof Client as Android".
type ClientIdentity struct {
	AsAndroid bool `json:"as_android"`
}

// ClientIdentityState is two facts that are not the same until the next
// connect: the choice as stored, and what the live connection opened with.
// Collapsing them is what makes a switch look applied when it is only pending.
type ClientIdentityState struct {
	AsAndroid bool `json:"as_android"`
	// InUseAsAndroid is what Telegram is being told now, by the connection that
	// is open. It changes only when a connection is made with the new choice.
	InUseAsAndroid bool `json:"in_use_as_android"`
}

// ClientIdentityState reports both, under the lock the connection start takes
// when it records what it opened with.
func (m *Manager) ClientIdentityState() ClientIdentityState {
	m.mu.Lock()
	defer m.mu.Unlock()
	return ClientIdentityState{AsAndroid: m.ClientIdentity().AsAndroid, InUseAsAndroid: m.identityInUse.AsAndroid}
}

// ClientIdentity returns the current switch. An unreadable value is treated as
// off, because the ordinary client is the safe default.
func (m *Manager) ClientIdentity() ClientIdentity {
	var id ClientIdentity
	if m.st == nil {
		return id
	}
	if raw, ok := m.st.GetKV(clientIdentityKey); ok && raw != "" {
		if err := json.Unmarshal([]byte(raw), &id); err != nil {
			return ClientIdentity{}
		}
	}
	return id
}

// SetClientIdentity stores the switch. The new value is used the next time the
// client connects; a live connection keeps the string it opened with, which is
// why the page says so rather than pretending the change is immediate.
func (m *Manager) SetClientIdentity(id ClientIdentity) error {
	if m.st == nil {
		return errors.New("no local store to keep the setting in")
	}
	raw, err := json.Marshal(id)
	if err != nil {
		return err
	}
	if err := m.st.PutKV(clientIdentityKey, string(raw)); err != nil {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "client_identity", Data: id})
	}
	return nil
}

// androidIdentity is what an Android client sends in initConnection. The values
// are a current device model, an Android API level and the official Android
// app's version string, because the point of the switch is to look like the
// client it claims to be rather than like a device nobody owns.
func androidIdentity(base telegram.DeviceConfig) telegram.DeviceConfig {
	base.DeviceModel = "Samsung SM-G998B"
	base.SystemVersion = "SDK 33"
	base.AppVersion = "10.14.5 (5419)"
	return base
}

// deviceConfig is the initConnection device block for a connection. With the
// switch off the base strings are returned untouched, which is what makes the
// default provably Uno's own.
func deviceConfig(base telegram.DeviceConfig, id ClientIdentity) telegram.DeviceConfig {
	if !id.AsAndroid {
		return base
	}
	return androidIdentity(base)
}
