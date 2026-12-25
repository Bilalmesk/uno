package tg

import (
	"strings"
	"testing"

	"github.com/gotd/td/telegram"
)

// The ordinary install tells Telegram it is Uno. Nothing about the client
// string changes until someone chooses it.
func TestTheClientStringIsUnoUntilChosen(t *testing.T) {
	m := ghostManager(t)
	if id := m.ClientIdentity(); id != (ClientIdentity{}) {
		t.Fatalf("a fresh account reports client identity %+v, want the default", id)
	}
	// A value that cannot be read must fall back to Uno's own strings.
	if err := m.st.PutKV(clientIdentityKey, "{not json"); err != nil {
		t.Fatal(err)
	}
	if id := m.ClientIdentity(); id != (ClientIdentity{}) {
		t.Fatalf("an unreadable value gave %+v, want the default", id)
	}
}

func TestTheClientStringChoiceSurvivesARestart(t *testing.T) {
	m := ghostManager(t)
	want := ClientIdentity{AsAndroid: true}
	if err := m.SetClientIdentity(want); err != nil {
		t.Fatal(err)
	}
	if got := m.ClientIdentity(); got != want {
		t.Fatalf("read back %+v, want %+v", got, want)
	}
}

// With the switch off the device block is the one Uno built, field for field.
// This is the test that would catch a spoof leaking into the default.
func TestTheSwitchOffSendsUnoOwnStrings(t *testing.T) {
	base := telegram.DeviceConfig{
		DeviceModel:    "Uno Desktop",
		SystemVersion:  "desktop",
		AppVersion:     "0.1.80",
		LangCode:       "en",
		SystemLangCode: "en",
	}
	if got := deviceConfig(base, ClientIdentity{}); got != base {
		t.Fatalf("with the switch off the device block is %+v, want %+v untouched", got, base)
	}
}

// With the switch on, the three fields Telegram records are the Android ones,
// the language is still the person's, and the result is not Uno's own block.
func TestTheSwitchOnSendsAnAndroidClient(t *testing.T) {
	base := telegram.DeviceConfig{
		DeviceModel:    "Uno Desktop",
		SystemVersion:  "desktop",
		AppVersion:     "0.1.80",
		LangCode:       "en",
		SystemLangCode: "en",
	}
	got := deviceConfig(base, ClientIdentity{AsAndroid: true})
	if got == base {
		t.Fatal("with the switch on the device block is unchanged")
	}
	if got.DeviceModel == base.DeviceModel || got.DeviceModel == "" {
		t.Fatalf("device model is %q, want an Android model", got.DeviceModel)
	}
	if got.SystemVersion == base.SystemVersion || !strings.HasPrefix(got.SystemVersion, "SDK") {
		t.Fatalf("system version is %q, want an Android SDK level", got.SystemVersion)
	}
	if got.AppVersion == base.AppVersion {
		t.Fatalf("app version is %q, want the Android app version", got.AppVersion)
	}
	if got.LangCode != base.LangCode || got.SystemLangCode != base.SystemLangCode {
		t.Fatalf("language changed to %q/%q, want the person's own", got.LangCode, got.SystemLangCode)
	}
}

// The switch is one bool in one place: turning it off again has to give the
// original block back, not a half-spoofed one.
func TestTurningTheSwitchOffRestoresUnoOwnStrings(t *testing.T) {
	base := telegram.DeviceConfig{DeviceModel: "Uno Desktop", SystemVersion: "desktop", AppVersion: "0.1.80"}
	m := ghostManager(t)
	if err := m.SetClientIdentity(ClientIdentity{AsAndroid: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.SetClientIdentity(ClientIdentity{}); err != nil {
		t.Fatal(err)
	}
	if got := deviceConfig(base, m.ClientIdentity()); got != base {
		t.Fatalf("after turning it off the device block is %+v, want %+v", got, base)
	}
}

// The stored choice and the one the live connection opened with are separate
// facts, and the page needs both: one is what the switch shows, the other is
// what Telegram is being told right now.
func TestTheStateSeparatesTheChoiceFromWhatIsInUse(t *testing.T) {
	m := ghostManager(t)
	if st := m.ClientIdentityState(); st != (ClientIdentityState{}) {
		t.Fatalf("a fresh account reports %+v, want both off", st)
	}
	if err := m.SetClientIdentity(ClientIdentity{AsAndroid: true}); err != nil {
		t.Fatal(err)
	}
	st := m.ClientIdentityState()
	if !st.AsAndroid || st.InUseAsAndroid {
		t.Fatalf("after choosing Android the state is %+v, want chosen but not in use", st)
	}
	// What a connect records.
	m.mu.Lock()
	m.identityInUse = ClientIdentity{AsAndroid: true}
	m.mu.Unlock()
	if st := m.ClientIdentityState(); !st.AsAndroid || !st.InUseAsAndroid {
		t.Fatalf("after a connect the state is %+v, want both on", st)
	}
}

// A manager with no store must refuse the write rather than panic: the page
// posts here before a profile exists in some test fixtures.
func TestSettingTheClientStringWithoutAStoreIsRefused(t *testing.T) {
	m := &Manager{}
	if err := m.SetClientIdentity(ClientIdentity{AsAndroid: true}); err == nil {
		t.Fatal("a manager with no store accepted the setting")
	}
}
