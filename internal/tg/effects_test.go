package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type fakeEffects struct {
	res   *tg.MessagesAvailableEffects
	err   error
	calls int
}

func (f *fakeEffects) MessagesGetAvailableEffects(context.Context, int) (tg.MessagesAvailableEffectsClass, error) {
	f.calls++
	if f.res == nil {
		return nil, f.err
	}
	return f.res, f.err
}

func TestEffectsComeBackInTheOrderTelegramSent(t *testing.T) {
	api := &fakeEffects{res: &tg.MessagesAvailableEffects{Effects: []tg.AvailableEffect{
		{ID: 5104841245755180586, Emoticon: "🔥"},
		{ID: 5107584321108051014, Emoticon: "🎉", PremiumRequired: true},
	}}}
	got, err := effectsVia(context.Background(), api)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d effects, want 2", len(got))
	}
	if got[0].ID != 5104841245755180586 || got[0].Emoticon != "🔥" {
		t.Fatalf("first effect is %+v, want the fire", got[0])
	}
	if !got[1].Premium {
		t.Fatalf("second effect is %+v, want the premium flag kept", got[1])
	}
}

// An entry with no id cannot be sent. It is dropped rather than offered and
// then refused at send time.
func TestAnEffectWithNoIDIsNotOffered(t *testing.T) {
	api := &fakeEffects{res: &tg.MessagesAvailableEffects{Effects: []tg.AvailableEffect{
		{ID: 0, Emoticon: "🔥"},
		{ID: 7, Emoticon: "🎉"},
	}}}
	got, err := effectsVia(context.Background(), api)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != 7 {
		t.Fatalf("got %+v, want only the effect with an id", got)
	}
}

// No effects is a state the page draws, not an error it apologises for.
func TestNoEffectsIsItsOwnAnswer(t *testing.T) {
	api := &fakeEffects{res: &tg.MessagesAvailableEffects{}}
	if _, err := effectsVia(context.Background(), api); !errors.Is(err, ErrNoEffects) {
		t.Fatalf("an empty list gave %v, want ErrNoEffects", err)
	}
}

// The send request carries the chosen effect and nothing else about it.
func TestASendCarriesTheEffectItWasGiven(t *testing.T) {
	req := sendTextRequest(nil, "hello", 0, 1, false, nil, 5104841245755180586)
	got, ok := req.GetEffect()
	if !ok || got != 5104841245755180586 {
		t.Fatalf("request effect = %d (set=%v), want the chosen id", got, ok)
	}
}

// The untouched state: a send with no effect chosen must not carry the field at
// all, because the field is conditional and a zero would name no effect.
func TestASendWithNoEffectChosenCarriesNone(t *testing.T) {
	req := sendTextRequest(nil, "hello", 0, 1, false, nil, 0)
	if got, ok := req.GetEffect(); ok {
		t.Fatalf("request carries effect %d, want none", got)
	}
}

// A bad id is refused before anything reaches the wire.
func TestANegativeEffectIsRefusedBeforeSending(t *testing.T) {
	m := ghostManager(t)
	_, err := m.SendText(context.Background(), "user:1", "hello", 0, false, nil, -5)
	if !errors.Is(err, ErrEffectInvalid) {
		t.Fatalf("send with a negative effect gave %v, want ErrEffectInvalid", err)
	}
}

// With no connection the list is refused in words the page can show, rather
// than as a nil list that reads as "Telegram offers nothing".
func TestEffectsWithoutAConnectionSaysSo(t *testing.T) {
	m := ghostManager(t)
	if _, err := m.Effects(context.Background()); err == nil {
		t.Fatal("Effects with no client returned no error")
	}
}
