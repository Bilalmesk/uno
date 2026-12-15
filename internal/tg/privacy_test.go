package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type fakeGlobalPrivacy struct {
	settings  tg.GlobalPrivacySettings
	getErr    error
	setErr    error
	writeBack *tg.GlobalPrivacySettings
	writes    int
}

func (f *fakeGlobalPrivacy) AccountGetGlobalPrivacySettings(context.Context) (*tg.GlobalPrivacySettings, error) {
	return &f.settings, f.getErr
}

func (f *fakeGlobalPrivacy) AccountSetGlobalPrivacySettings(_ context.Context, value tg.GlobalPrivacySettings) (*tg.GlobalPrivacySettings, error) {
	f.writes++
	f.writeBack = &value
	return &value, f.setErr
}

func TestReadTimePrivacyPreservesOtherTelegramSettings(t *testing.T) {
	for _, hide := range []bool{false, true} {
		f := &fakeGlobalPrivacy{}
		f.settings.SetArchiveAndMuteNewNoncontactPeers(true)
		f.settings.SetKeepArchivedFolders(true)
		f.settings.SetDisplayGiftsButton(true)
		f.settings.SetHideReadMarks(!hide)
		before := f.settings

		got, err := setReadTimePrivacy(context.Background(), f, hide)
		if err != nil || got != hide || f.writes != 1 {
			t.Fatalf("got %v, err %v, writes %d", got, err, f.writes)
		}
		if f.settings != before {
			t.Fatal("modified the fetched settings in place")
		}
		f.writeBack.SetHideReadMarks(!hide)
		if *f.writeBack != before {
			t.Fatalf("unrelated privacy preferences changed: %v", f.writeBack)
		}
	}
}

func TestReadTimePrivacyDoesNotWriteWithoutAFreshChange(t *testing.T) {
	f := &fakeGlobalPrivacy{}
	if _, err := setReadTimePrivacy(context.Background(), f, false); err != nil || f.writes != 0 {
		t.Fatalf("unchanged preference caused a write: %v, %d", err, f.writes)
	}
	f.getErr = errors.New("Telegram unavailable")
	if _, err := setReadTimePrivacy(context.Background(), f, true); !errors.Is(err, f.getErr) || f.writes != 0 {
		t.Fatalf("could not load but attempted write: %v, %d", err, f.writes)
	}
	f.getErr = nil
	f.setErr = errors.New("could not save")
	if _, err := setReadTimePrivacy(context.Background(), f, true); !errors.Is(err, f.setErr) || f.writes != 1 {
		t.Fatalf("expected a single attempted write and visible failure: %v, %d", err, f.writes)
	}
}
