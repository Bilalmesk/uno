package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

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

func TestTranslatePlainTextRequestsExactVerifiedTextNotMutableMessageID(t *testing.T) {
	fixture := &translateFixture{result: translation("bonjour", "au revoir")}
	got, err := translatePlainText(t.Context(), fixture, []string{"hello", "goodbye"}, "fr")
	if err != nil || len(got) != 2 || got[0] != "bonjour" || got[1] != "au revoir" {
		t.Fatalf("translations=%v err=%v", got, err)
	}
	req := fixture.asked
	if req == nil || req.ToLang != "fr" || !req.Flags.Has(1) || req.Flags.Has(0) ||
		req.Peer != nil || len(req.ID) != 0 || len(req.Text) != 2 ||
		req.Text[0].Text != "hello" || req.Text[1].Text != "goodbye" || len(req.Text[0].Entities) != 0 {
		t.Fatalf("unexpected dummy RPC: %+v", req)
	}
}

func TestTranslateIDsRejectsInvalidAndDeduplicates(t *testing.T) {
	for _, ids := range [][]int{nil, {0}, {-1}, {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}} {
		if _, err := translateIDs(ids); err == nil {
			t.Fatalf("accepted invalid ids: %v", ids)
		}
	}
	got, err := translateIDs([]int{5, 5, 6})
	if err != nil || len(got) != 2 || got[0] != 5 || got[1] != 6 {
		t.Fatalf("ids=%v err=%v", got, err)
	}
}

func TestTranslateRevisionRejectsMissingExtraAndOversized(t *testing.T) {
	for _, sources := range []map[int]TranslateRevision{
		nil, {2: {Text: "wrong id"}}, {1: {Text: " "}}, {1: {Text: "x", EditTS: -1}},
		{1: {Text: strings.Repeat("x", maxTranslateTextBytes+1)}},
		{1: {Text: "x"}, 2: {Text: "extra"}},
	} {
		if err := ValidateTranslateRevisions([]int{1}, sources); !errors.Is(err, ErrTranslateSource) {
			t.Fatal("invalid exact provenance was accepted")
		}
	}
	if err := ValidateTranslateRevisions([]int{1}, map[int]TranslateRevision{1: {Text: "plain"}}); err != nil {
		t.Fatal(err)
	}
}

func TestTranslateMessagesSaysWhatWentWrong(t *testing.T) {
	fixture := &translateFixture{result: translation("only one")}
	if _, err := translatePlainText(t.Context(), fixture, []string{"one", "two"}, "ar"); !errors.Is(err, ErrTranslatePartial) {
		t.Fatalf("short answer err=%v, want ErrTranslatePartial", err)
	}
	refused := &translateFixture{err: tgerr.New(400, "PREMIUM_ACCOUNT_REQUIRED")}
	if _, err := translatePlainText(t.Context(), refused, []string{"one"}, "ar"); !errors.Is(err, ErrTranslateUnavailable) {
		t.Fatalf("refusal err=%v, want ErrTranslateUnavailable", err)
	}
	flood := &translateFixture{err: tgerr.New(420, "FLOOD_WAIT_12")}
	_, err := translatePlainText(t.Context(), flood, []string{"one"}, "ar")
	var wait *WaitError
	if !errors.As(err, &wait) || wait.D.Seconds() != 12 {
		t.Fatalf("flood err=%v, want a 12s wait", err)
	}
}

func TestTranslateLanguageMustBeTwoLetters(t *testing.T) {
	for _, ok := range []string{"ar", "AR", " en "} {
		if _, err := normalizeTranslateLang(ok); err != nil {
			t.Fatalf("%q was refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "a", "arabic", "a1", "ar-eg"} {
		if _, err := normalizeTranslateLang(bad); err == nil {
			t.Fatalf("%q was accepted", bad)
		}
	}
}

type scopedTranslationFixture struct {
	videoSaveRPC // Unexpected message or chat namespace calls fail the test.
	translateFixture
	t          *testing.T
	remote     *tg.Message
	chat       *tg.Channel
	lookups    int
	translated int
	after      func()
}

func (f *scopedTranslationFixture) ChannelsGetMessages(_ context.Context, req *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error) {
	f.lookups++
	channel, ok := req.Channel.(*tg.InputChannel)
	if !ok || channel.ChannelID != 5 || channel.AccessHash != 888 || len(req.ID) != 1 ||
		req.ID[0].(*tg.InputMessageID).ID != 12 {
		f.t.Fatal("wrong proof peer or message")
	}
	if f.remote == nil {
		return &tg.MessagesChannelMessages{Chats: []tg.ChatClass{f.chat}}, nil
	}
	return &tg.MessagesChannelMessages{Messages: []tg.MessageClass{f.remote}, Chats: []tg.ChatClass{f.chat}}, nil
}

func (f *scopedTranslationFixture) MessagesTranslateText(ctx context.Context, req *tg.MessagesTranslateTextRequest) (*tg.MessagesTranslateResult, error) {
	f.translated++
	result, err := f.translateFixture.MessagesTranslateText(ctx, req)
	if f.after != nil {
		f.after()
	}
	return result, err
}

func TestScopedTranslationRefusesConcealedStaleOrRetiredSources(t *testing.T) {
	for _, name := range []string{"allowed", "protected-message", "protected-chat", "wrong-peer", "wrong-id",
		"changed-text", "changed-edit", "concealed-input", "media", "missing", "timer", "stale-cache",
		"retired-before", "retired-after", "cache-change-after", "remote-edit-after", "remote-protect-after", "concealed-result"} {
		t.Run(name, func(t *testing.T) {
			const peerKey = "channel:5"
			const id = 12
			source := TranslateRevision{Text: "visible dummy", EditTS: 50}
			row := store.Message{PeerKey: peerKey, MsgID: id, Text: source.Text, EditTS: source.EditTS}
			f := &scopedTranslationFixture{
				t: t, translateFixture: translateFixture{result: translation("translated dummy")},
				remote: &tg.Message{ID: id, PeerID: &tg.PeerChannel{ChannelID: 5}, Message: source.Text, EditDate: 50},
				chat:   &tg.Channel{ID: 5},
			}
			active := true
			wantCalls, wantLookups := 0, 1
			switch name {
			case "allowed":
				wantCalls, wantLookups = 1, 2
			case "protected-message":
				f.remote.Noforwards = true
			case "protected-chat":
				f.chat.Noforwards = true
			case "wrong-peer":
				f.remote.PeerID = &tg.PeerChannel{ChannelID: 6}
			case "wrong-id":
				f.remote.ID = 13
			case "changed-text":
				f.remote.Message = "different dummy"
			case "changed-edit":
				f.remote.EditDate++
			case "concealed-input":
				f.remote.Entities = []tg.MessageEntityClass{&tg.MessageEntitySpoiler{Offset: 0, Length: 7}}
			case "media":
				f.remote.Media = &tg.MessageMediaPhoto{}
			case "missing":
				f.remote = nil
			case "timer":
				f.remote.TTLPeriod = 15
			case "stale-cache":
				row.Text = "changed dummy"
				wantLookups = 0
			case "retired-before":
				active = false
				wantLookups = 0
			case "retired-after":
				f.after = func() { active = false }
				wantCalls = 1
			case "cache-change-after":
				f.after = func() { row.Hidden = true }
				wantCalls = 1
			case "remote-edit-after":
				f.after = func() { f.remote.EditDate++ }
				wantCalls, wantLookups = 1, 2
			case "remote-protect-after":
				f.after = func() { f.chat.Noforwards = true }
				wantCalls, wantLookups = 1, 2
			case "concealed-result":
				f.result.Result[0].Entities = []tg.MessageEntityClass{&tg.MessageEntitySpoiler{Offset: 0, Length: 7}}
				wantCalls = 1
			}
			got, err := scopedTranslation(t.Context(), f, &tg.InputPeerChannel{ChannelID: 5, AccessHash: 888},
				peerKey, 90, []int{id}, "ar", map[int]TranslateRevision{id: source},
				func() bool { return active }, func(checkID int, rev TranslateRevision) bool {
					return cachedTranslateSource(row, peerKey, checkID, rev)
				})
			if name == "allowed" {
				if err != nil || len(got) != 1 || got[0] != "translated dummy" || f.asked.Text[0].Text != source.Text {
					t.Fatalf("allowed result=%v err=%v", got, err)
				}
			} else if !errors.Is(err, ErrTranslateSource) || len(got) != 0 {
				t.Fatalf("refused result=%v err=%v", got, err)
			}
			if f.translated != wantCalls || f.lookups != wantLookups {
				t.Fatalf("translation/proof calls=%d/%d, want %d/%d", f.translated, f.lookups, wantCalls, wantLookups)
			}
		})
	}
}

func TestCachedTranslationSourceIsExactAndOrdinary(t *testing.T) {
	const peer = "channel:5"
	source := TranslateRevision{Text: "plain", EditTS: 7}
	row := store.Message{PeerKey: peer, MsgID: 12, Text: source.Text, EditTS: source.EditTS}
	if !cachedTranslateSource(row, peer, 12, source) {
		t.Fatal("ordinary current row refused before remote proof")
	}
	for _, mutate := range []func(*store.Message){
		func(m *store.Message) { m.PeerKey = "channel:6" },
		func(m *store.Message) { m.MsgID++ },
		func(m *store.Message) { m.EditTS++ },
		func(m *store.Message) { m.Text = "another revision" },
		func(m *store.Message) { m.Entities = "[{}]" },
		func(m *store.Message) { m.MediaKind = "photo" },
		func(m *store.Message) { m.Deleted = true },
		func(m *store.Message) { m.Hidden = true },
		func(m *store.Message) { m.AutoDelete = true },
		func(m *store.Message) { m.TTL = 15 },
		func(m *store.Message) { m.Noforwards = store.ProtectionProtected },
	} {
		changed := row
		mutate(&changed)
		if cachedTranslateSource(changed, peer, 12, source) {
			t.Fatal("different, concealed, protected or timed row accepted")
		}
	}
}
