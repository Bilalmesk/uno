package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// translateFixture answers the one call translation makes and records what it
// was asked, so the request's shape is a fact in the test rather than a hope.
type translateFixture struct {
	result *tg.MessagesTranslateResult
	err    error
	asked  *tg.MessagesTranslateTextRequest
}

func (f *translateFixture) MessagesTranslateText(_ context.Context, req *tg.MessagesTranslateTextRequest) (*tg.MessagesTranslateResult, error) {
	f.asked = req
	if f.err != nil {
		return nil, f.err
	}
	return f.result, nil
}

func translation(texts ...string) *tg.MessagesTranslateResult {
	out := &tg.MessagesTranslateResult{}
	for _, text := range texts {
		out.Result = append(out.Result, tg.TextWithEntities{Text: text})
	}
	return out
}

func TestTranslateMessagesAsksForTheChatAndTheLanguage(t *testing.T) {
	fixture := &translateFixture{result: translation("bonjour", "au revoir")}
	peer := &tg.InputPeerChannel{ChannelID: 7, AccessHash: 99}
	got, err := translateMessages(context.Background(), fixture, peer, []int{11, 12}, "fr")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "bonjour" || got[1] != "au revoir" {
		t.Fatalf("translations = %v", got)
	}
	if fixture.asked == nil {
		t.Fatal("nothing was asked")
	}
	if fixture.asked.ToLang != "fr" {
		t.Fatalf("language = %q, want fr", fixture.asked.ToLang)
	}
	if asked, ok := fixture.asked.Peer.(*tg.InputPeerChannel); !ok || asked.ChannelID != 7 || asked.AccessHash != 99 {
		t.Fatalf("peer = %+v", fixture.asked.Peer)
	}
	if len(fixture.asked.ID) != 2 || fixture.asked.ID[0] != 11 || fixture.asked.ID[1] != 12 {
		t.Fatalf("ids = %v", fixture.asked.ID)
	}
	// The ids travel in the request's conditional field: a request built without
	// the flag set sends no ids at all and translates nothing.
	if !fixture.asked.Flags.Has(0) {
		t.Fatal("the message ids were not set on the request")
	}
}

func TestTranslateMessagesRefusesWhatItCannotAsk(t *testing.T) {
	fixture := &translateFixture{result: translation("x")}
	peer := &tg.InputPeerUser{UserID: 1}
	cases := []struct {
		name string
		ids  []int
		want error
	}{
		{name: "no ids", ids: nil, want: ErrTranslateEmpty},
		{name: "a zero id", ids: []int{0}, want: ErrTranslateEmpty},
		{name: "a negative id", ids: []int{-4}, want: ErrTranslateEmpty},
		{name: "more than one call carries", ids: []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, want: ErrTranslateCount},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := translateMessages(context.Background(), fixture, peer, tc.ids, "ar"); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if fixture.asked != nil {
				t.Fatal("a refused request still reached Telegram")
			}
		})
	}
}

func TestTranslateMessagesRepeatsAnIdOnce(t *testing.T) {
	fixture := &translateFixture{result: translation("once", "twice")}
	clean, err := translateIDs([]int{5, 5, 6})
	if err != nil {
		t.Fatal(err)
	}
	if len(clean) != 2 || clean[0] != 5 || clean[1] != 6 {
		t.Fatalf("ids = %v", clean)
	}
	if _, err := translateMessages(context.Background(), fixture, &tg.InputPeerUser{UserID: 1}, clean, "ar"); err != nil {
		t.Fatal(err)
	}
	if len(fixture.asked.ID) != 2 {
		t.Fatalf("asked for %v", fixture.asked.ID)
	}
}

func TestTranslateMessagesSaysWhatWentWrong(t *testing.T) {
	peer := &tg.InputPeerUser{UserID: 1}
	// A short answer is not a translation of what was asked: one message would
	// be silently left in its own language.
	fixture := &translateFixture{result: translation("only one")}
	if _, err := translateMessages(context.Background(), fixture, peer, []int{1, 2}, "ar"); !errors.Is(err, ErrTranslatePartial) {
		t.Fatalf("short answer err = %v, want ErrTranslatePartial", err)
	}
	// The service refusing the account is its own sentence, not a generic one.
	refused := &translateFixture{err: tgerr.New(400, "PREMIUM_ACCOUNT_REQUIRED")}
	if _, err := translateMessages(context.Background(), refused, peer, []int{1}, "ar"); !errors.Is(err, ErrTranslateUnavailable) {
		t.Fatalf("refusal err = %v, want ErrTranslateUnavailable", err)
	}
	// A flood wait keeps its countdown: the page shows a time, not a shrug.
	flood := &translateFixture{err: tgerr.New(420, "FLOOD_WAIT_12")}
	_, err := translateMessages(context.Background(), flood, peer, []int{1}, "ar")
	var wait *WaitError
	if !errors.As(err, &wait) || wait.D.Seconds() != 12 {
		t.Fatalf("flood err = %v, want a 12s wait", err)
	}
}

func TestTranslateLanguageMustBeTwoLetters(t *testing.T) {
	for _, ok := range []string{"ar", "AR", " en "} {
		if _, err := normalizeTranslateLang(ok); err != nil {
			t.Fatalf("%q was refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "a", "arabic", "a1", "ar-eg"} {
		if _, err := normalizeTranslateLang(bad); !errors.Is(err, ErrTranslateTarget) {
			t.Fatalf("%q was accepted", bad)
		}
	}
}
