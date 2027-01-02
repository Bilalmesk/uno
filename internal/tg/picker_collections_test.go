package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
)

func TestPickerCollections(t *testing.T) {
	const id int64 = 5361600000000000001
	sticker := stickerDocument(id, "image/webp")
	gif := stickerDocument(35, "video/mp4")
	gif.Attributes = []tg.DocumentAttributeClass{&tg.DocumentAttributeAnimated{}}
	mixed := []tg.DocumentClass{&tg.DocumentEmpty{}, sticker, sticker, gif}
	calls := 0
	m := stickerTestManager(t, telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			calls++
			switch req := in.(type) {
			case *tg.MessagesGetRecentStickersRequest:
				out.(*tg.MessagesRecentStickersBox).RecentStickers = &tg.MessagesRecentStickers{Stickers: mixed}
			case *tg.MessagesGetFavedStickersRequest:
				out.(*tg.MessagesFavedStickersBox).FavedStickers = &tg.MessagesFavedStickers{Stickers: mixed}
			case *tg.MessagesGetSavedGifsRequest:
				out.(*tg.MessagesSavedGifsBox).SavedGifs = &tg.MessagesSavedGifs{Gifs: mixed}
			case *tg.MessagesFaveStickerRequest:
				doc := req.ID.(*tg.InputDocument)
				if doc.ID != id || doc.AccessHash != sticker.AccessHash || req.Unfave != (calls == 4) {
					return errors.New("incorrect favorite reference or flag")
				}
				out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
			case *tg.MessagesSaveGifRequest:
				if !req.Unsave || req.ID.(*tg.InputDocument).ID != gif.ID {
					return errors.New("wrong GIF")
				}
				out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
			case *tg.MessagesSendMediaRequest:
				doc := req.Media.(*tg.InputMediaDocument).ID.(*tg.InputDocument)
				if doc.ID != gif.ID || !req.Silent {
					return errors.New("incorrect GIF send")
				}
				out.(*tg.UpdatesBox).Updates = &tg.Updates{}
			default:
				return fmt.Errorf("unexpected %T", in)
			}
			return nil
		}
	}))
	m.state = StateReady
	ctx := t.Context()
	for _, key := range []int64{RecentStickers, FavoriteStickers, SavedGIFs} {
		list, err := m.PickerCollection(ctx, key)
		if err != nil || len(list) != 1 {
			t.Fatalf("collection %d: %v %v", key, list, err)
		}
		if key == SavedGIFs {
			if list[0].Kind != "gif" || list[0].DocID != gif.ID {
				t.Fatal(list)
			}
			if err := m.ChangePickerCollection(ctx, "favorite", gif.ID); !errors.Is(err, ErrStickerNotLoaded) {
				t.Fatal("GIF accepted as sticker")
			}
			if _, err := m.SendSticker(ctx, "user:30", gif.ID, true); err != nil {
				t.Fatal(err)
			}
			if err := m.ChangePickerCollection(ctx, "remove-gif", gif.ID); err != nil {
				t.Fatal(err)
			}
			if _, ok := m.stickerByID(gif.ID); ok {
				t.Fatal("removed GIF still available")
			}
			continue
		}
		if list[0].DocID != id || list[0].Kind != "sticker" {
			t.Fatal(list)
		}
		action := "favorite"
		if key == FavoriteStickers {
			action = "unfavorite"
		}
		if err := m.ChangePickerCollection(ctx, action, id); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 7 {
		t.Fatalf("%d requests", calls)
	}
}

func TestClearRecentRejectsOlderList(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	m := stickerTestManager(t, telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetRecentStickersRequest:
				close(started)
				select {
				case <-release:
				case <-ctx.Done():
					return ctx.Err()
				}
				out.(*tg.MessagesRecentStickersBox).RecentStickers = &tg.MessagesRecentStickers{Stickers: []tg.DocumentClass{stickerDocument(1, "image/webp")}}
			case *tg.MessagesClearRecentStickersRequest:
				out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
			default:
				return fmt.Errorf("unexpected %T", in)
			}
			return nil
		}
	}))
	m.state = StateReady
	done := make(chan error, 1)
	go func() { _, err := m.PickerCollection(t.Context(), RecentStickers); done <- err }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("list failed early: %v", err)
	}
	err := m.ChangePickerCollection(t.Context(), "clear-recent", 0)
	close(release)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, errCollectionChanged) {
		t.Fatalf("old list returned %v", err)
	}
	if _, ok := m.stickerByID(1); ok {
		t.Fatal("cleared document returned")
	}
}

func TestStickerSearchSendsOnlyExplicitQuery(t *testing.T) {
	calls := 0
	m := stickerTestManager(t, telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			calls++
			req, ok := in.(*tg.MessagesSearchStickersRequest)
			if !ok || req.Q != "قطة" || req.Emoticon != "" || req.Emojis || req.Limit != 50 || len(req.LangCode) != 1 || req.LangCode[0] != "ar" {
				return fmt.Errorf("unexpected search %+v", in)
			}
			mask := stickerDocument(2, "image/webp")
			mask.Attributes = []tg.DocumentAttributeClass{&tg.DocumentAttributeSticker{Mask: true}}
			out.(*tg.MessagesFoundStickersBox).FoundStickers = &tg.MessagesFoundStickers{Stickers: []tg.DocumentClass{mask, stickerDocument(1, "image/webp")}}
			return nil
		}
	}))
	m.state = StateReady
	ctx := t.Context()
	if _, err := m.SearchStickers(ctx, "  ", "", "en"); err == nil {
		t.Fatal("accepted empty query")
	}
	list, err := m.SearchStickers(ctx, " قطة ", "", "ar")
	if err != nil || len(list) != 1 || list[0].DocID != 1 {
		t.Fatalf("search %v: %v", list, err)
	}
	if _, ok := m.refreshSticker(ctx, 1); ok || calls != 1 {
		t.Fatal("search was repeated without input")
	}
}
