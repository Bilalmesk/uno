package tg

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/config"
	"uno/internal/store"
)

type giftPreviewFixture struct {
	t      *testing.T
	want   tg.InputPeerClass
	page   *tg.PaymentsSavedStarGifts
	err    error
	calls  int
	onCall func()
}

func (f *giftPreviewFixture) PaymentsGetSavedStarGifts(_ context.Context, req *tg.PaymentsGetSavedStarGiftsRequest) (*tg.PaymentsSavedStarGifts, error) {
	f.t.Helper()
	f.calls++
	req.SetFlags()
	if f.calls != 1 || !reflect.DeepEqual(req.Peer, f.want) || req.Offset != "" || req.CollectionID != 0 ||
		req.SortByValue || req.ExcludeSaved || req.ExcludeUnique || req.ExcludeUnlimited ||
		req.Limit != 6 || !req.GetExcludeUnsaved() || !req.Flags.Has(0) ||
		!req.GetExcludeHosted() || !req.Flags.Has(10) {
		f.t.Fatal("profile preview must be one exact, capped request excluding unsaved and hosted gifts")
	}
	if f.onCall != nil {
		f.onCall()
	}
	return f.page, f.err
}

func demoRegularGift(title string) *tg.StarGift {
	g := &tg.StarGift{ID: 7001, Sticker: &tg.Document{ID: 7002, AccessHash: 7003}, Stars: 7004}
	if title != "" {
		g.SetTitle(title)
	}
	return g
}

func TestProfileGiftRequestProjectsDisplayOnlyAndCapsWithoutPaging(t *testing.T) {
	peer := profileGiftPeer{kind: store.KindUser, id: 90, self: true}
	gift := &tg.StarGiftUnique{ID: 7703, GiftID: 7704, Title: "  Starlight   ", Slug: "PRIVATE-SLUG", Num: 7705,
		OwnerID: &tg.PeerUser{UserID: 90}, ValueCurrency: "PRIVATE-CURRENCY", ValueAmount: 7706}
	page := &tg.PaymentsSavedStarGifts{NextOffset: "PRIVATE-PAGE-CURSOR", Count: 7712,
		Gifts: []tg.SavedStarGift{
			{Date: 9, Gift: demoRegularGift(""), FromID: &tg.PeerUser{UserID: 7707},
				Message: tg.TextWithEntities{Text: "PRIVATE-MESSAGE"}, MsgID: 7708, SavedID: 7709, UpgradeStars: 7710,
				PrepaidUpgradeHash: "PRIVATE-UPGRADE"},
			{Date: 9, Gift: gift},
			{Date: 9, Gift: demoRegularGift("Comet")},
			{Date: 9, Unsaved: true, Gift: demoRegularGift("PRIVATE-UNSAVED")},
			{Date: 9, Refunded: true, Gift: demoRegularGift("PRIVATE-REFUNDED")},
			{Date: 9, Gift: &tg.StarGiftUnique{ID: 30, GiftID: 31, Title: "PRIVATE-OTHER-OWNER", OwnerID: &tg.PeerUser{UserID: 7}}},
			{Date: 9, Gift: demoRegularGift("OUTSIDE-PREVIEW")},
		},
		Users: []tg.UserClass{&tg.User{ID: 7711, FirstName: "PRIVATE-SENDER"}}}
	f := &giftPreviewFixture{t: t, want: &tg.InputPeerSelf{}, page: page}
	out, err := fetchProfileGifts(t.Context(), f, "user:90", peer, func() bool { return true })
	if err != nil || f.calls != 1 {
		t.Fatalf("calls=%d, error %v", f.calls, err)
	}
	if !reflect.DeepEqual(out.Gifts, []ProfileGiftTile{{Kind: "gift", Title: ""}, {Kind: "collectible", Title: "Starlight"}, {Kind: "gift", Title: "Comet"}}) {
		t.Fatalf("unsafe or incomplete projection: %+v", out)
	}
	raw, err := json.Marshal(out)
	if err != nil || string(raw) != `{"peer":"user:90","gifts":[{"kind":"gift","title":""},{"kind":"collectible","title":"Starlight"},{"kind":"gift","title":"Comet"}]}` {
		t.Fatalf("unexpected fields in profile preview: %s (%v)", raw, err)
	}
}

func TestProfileGiftIneligibleAndMalformedCasesNeverMakeTiles(t *testing.T) {
	p := profileGiftPeer{kind: store.KindChannel, id: 9, hash: 7}
	for _, bad := range []tg.SavedStarGift{
		{Date: 0, Gift: demoRegularGift("undated")}, {Date: 1},
		{Date: 1, Gift: (*tg.StarGift)(nil)}, {Date: 1, Gift: &tg.StarGift{ID: 1}},
		{Date: 1, Gift: &tg.StarGift{ID: 1, Sticker: &tg.DocumentEmpty{ID: 2}}},
		{Date: 1, Gift: demoRegularGift(string([]byte{0xff}))},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "burned", Burned: true}},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: " "}},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "user, not this channel", OwnerID: &tg.PeerUser{UserID: 9}}},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "alternate owner", OwnerName: "Fixture name"}},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "wallet owner", OwnerAddress: "PRIVATE-ADDRESS"}},
		{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "hosted fixture", HostID: &tg.PeerChannel{ChannelID: 9}}},
	} {
		if _, ok := profileGiftTile(bad, p); ok {
			t.Fatalf("malformed gift became a tile, kind %T", bad.Gift)
		}
	}
	visible := tg.SavedStarGift{Date: 1, Gift: &tg.StarGiftUnique{ID: 1, GiftID: 2, Title: "نجم " + strings.Repeat("ب", 100), OwnerID: &tg.PeerChannel{ChannelID: 9}}}
	tile, ok := profileGiftTile(visible, p)
	if !ok || len([]rune(tile.Title)) != 80 || !strings.HasPrefix(tile.Title, "نجم") {
		t.Fatalf("owned channel gift not projected with a bounded title: %+v", tile)
	}
}

func TestProfileGiftNotReadyNotEmptyAndRetiredAccountStaySeparate(t *testing.T) {
	p := profileGiftPeer{kind: store.KindUser, id: 7, hash: 8}
	want := &tg.InputPeerUser{UserID: 7, AccessHash: 8}
	for _, tc := range []struct {
		name   string
		page   *tg.PaymentsSavedStarGifts
		err    error
		wantOK bool
		retire bool
	}{
		{name: "server-confirmed empty", page: &tg.PaymentsSavedStarGifts{}, wantOK: true},
		{name: "missing reply"},
		{name: "transport error hides raw data", err: errors.New("PRIVATE-RAW")},
		{name: "truncated", page: &tg.PaymentsSavedStarGifts{Count: 2, NextOffset: "continue"}},
		{name: "unexpected private cards", page: &tg.PaymentsSavedStarGifts{Count: 0, Gifts: []tg.SavedStarGift{{Date: 1, Unsaved: true, Gift: demoRegularGift("private")}}}},
		{name: "retired after result arrived", page: &tg.PaymentsSavedStarGifts{Gifts: []tg.SavedStarGift{{Date: 1, Gift: demoRegularGift("stale")}}}, retire: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ok := true
			f := &giftPreviewFixture{t: t, want: want, page: tc.page, err: tc.err}
			if tc.retire {
				f.onCall = func() { ok = false }
			}
			out, err := fetchProfileGifts(t.Context(), f, "user:7", p, func() bool { return ok })
			if tc.wantOK {
				if err != nil || out.Gifts == nil || len(out.Gifts) != 0 || out.Peer != "user:7" {
					t.Fatalf("verified empty: %+v, %v", out, err)
				}
			} else if !errors.Is(err, ErrProfileGiftsUnavailable) || out.Gifts != nil || out.Peer != "" {
				t.Fatalf("unavailable looked like a successful or stale preview: %+v, %v", out, err)
			}
		})
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	f := &giftPreviewFixture{t: t, want: want, page: &tg.PaymentsSavedStarGifts{}}
	if _, err := fetchProfileGifts(ctx, f, "user:7", p, func() bool { return false }); !errors.Is(err, ErrProfileGiftsUnavailable) || f.calls != 0 {
		t.Fatalf("cancelled preview used Telegram: %v, %d calls", err, f.calls)
	}
}

func TestProfileGiftsTargetOnlySelfKnownUsersAndBroadcastChannels(t *testing.T) {
	user := store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, AccessHash: 8}
	channel := store.Peer{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 10}
	dir := t.TempDir()
	st, err := store.Open(dir + "/local.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for _, p := range []store.Peer{user, channel} {
		if err := st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
	}
	m := New(dir, config.Config{}, st, nil)
	for _, tc := range []struct {
		key  string
		want tg.InputPeerClass
	}{
		{"user:7", &tg.InputPeerUser{UserID: 7, AccessHash: 8}},
		{"user:90", &tg.InputPeerSelf{}},
		{"channel:9", &tg.InputPeerChannel{ChannelID: 9, AccessHash: 10}},
	} {
		got, err := m.profileGiftTarget(tc.key, 90)
		if err != nil || !reflect.DeepEqual(got.input(), tc.want) {
			t.Fatalf("unusable exact peer %s: %+v, %v", tc.key, got, err)
		}
	}
	for _, bad := range []store.Peer{
		{Key: "user:0", Kind: store.KindUser, ID: 0, AccessHash: 8},
		{Key: "user:7", Kind: store.KindUser, ID: 7},
		{Key: "user:7", Kind: store.KindUser, ID: 7, AccessHash: 8, Self: true},
		{Key: "user:7", Kind: store.KindUser, ID: 7, AccessHash: 8, Bot: true},
		{Key: "user:7", Kind: store.KindUser, ID: 7, AccessHash: 8, Deleted: true},
		{Key: "user:7", Kind: store.KindUser, ID: 9, AccessHash: 8},
		{Key: "chat:7", Kind: store.KindChat, ID: 7, AccessHash: 8},
		{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 10, Group: true},
	} {
		if p, err := knownProfileGiftPeer(bad.Key, bad); !errors.Is(err, ErrProfileGiftsUnavailable) || p.input() != nil {
			t.Fatalf("ineligible target accepted: %+v", bad)
		}
	}
	if _, err := m.profileGiftTarget("user:1024", 90); !errors.Is(err, ErrProfileGiftsUnavailable) {
		t.Fatal("unknown peer accepted")
	}
}
