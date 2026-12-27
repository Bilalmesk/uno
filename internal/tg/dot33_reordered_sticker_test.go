package tg

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
)

func TestDot33StickerDetailGeneration(t *testing.T) {
	for _, mode := range []string{"remove", "remove-readd", "newer-detail", "newer-wrong-set", "newer-archived", "replacement"} {
		t.Run(mode, func(t *testing.T) {
			const sid, other, oldID, newID, otherID = int64(91), int64(92), int64(902), int64(903), int64(904)
			var removed atomic.Bool
			var calls atomic.Int32
			entered, release := make(chan struct{}), make(chan struct{})
			held := mode == "remove" || mode == "remove-readd" || mode == "newer-detail" || mode == "newer-wrong-set" || mode == "newer-archived"
			mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
				return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
					switch req := in.(type) {
					case *tg.MessagesGetAllStickersRequest:
						sets := []tg.StickerSet{{ID: other, AccessHash: 92, Count: 1}}
						if !removed.Load() {
							sets = append(sets, tg.StickerSet{ID: sid, AccessHash: 91, Count: 1})
						}
						out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: sets}
					case *tg.MessagesGetStickerSetRequest:
						id := req.Stickerset.(*tg.InputStickerSetID).ID
						if id == other {
							out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{Set: tg.StickerSet{ID: other, AccessHash: 92, Count: 1}, Documents: []tg.DocumentClass{stickerDocument(otherID, "image/webp")}}
							return nil
						}
						n := calls.Add(1)
						docID := oldID
						set := tg.StickerSet{ID: sid, AccessHash: 91, Count: 1}
						if n == 2 && held {
							close(entered)
							<-release
                            if mode == "newer-wrong-set" { set.ID = other }; if mode == "newer-archived" { set.Archived = true }
						}
						if n > 1 && !(held && n == 2) {
							docID = newID
							switch mode {
							case "wrong-set":
								set.ID = other
							case "failed":
								return fmt.Errorf("fixture offline")
							case "partial":
								set.Count = 2
							}
						}
						out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{Set: set, Documents: []tg.DocumentClass{stickerDocument(docID, "image/webp")}}
					default:
						return fmt.Errorf("unexpected RPC %T", in)
					}
					return nil
				}
			})
			m := stickerTestManager(t, mock)
			if _, err := m.StickerPacks(t.Context()); err != nil { t.Fatal(err) }
			if _, err := m.Stickers(t.Context(), other); err != nil { t.Fatal(err) }
			if _, err := m.Stickers(t.Context(), sid); err != nil { t.Fatal(err) }
			if held {
				type answer struct { n int; err error }
				done := make(chan answer, 1)
				go func() { got, err := m.Stickers(t.Context(), sid); done <- answer{len(got), err} }()
				<-entered
				var actionErr error
				if mode == "newer-detail" || mode == "newer-wrong-set" || mode == "newer-archived" {
					_, actionErr = m.Stickers(t.Context(), sid)
				} else {
					removed.Store(true)
					_, actionErr = m.StickerPacks(t.Context())
					if mode == "remove-readd" && actionErr == nil {
						removed.Store(false)
						_, actionErr = m.StickerPacks(t.Context())
						if actionErr == nil { _, actionErr = m.Stickers(t.Context(), sid) }
					}
				}
				close(release)
				got := <-done
				if actionErr != nil { t.Fatal(actionErr) }
				t.Logf("stale held response docs=%d err=%v", got.n, got.err)
				if mode != "newer-detail" && (got.n != 0 || got.err == nil) { t.Error("retired detail was accepted") }
			} else {
				got, err := m.Stickers(t.Context(), sid)
				wantError := mode != "replacement"
				if (err != nil) != wantError || (!wantError && len(got) != 1) { t.Errorf("detail docs=%d err=%v", len(got), err) }
			}
			_, oldCached := m.stickerByID(oldID)
			_, newCached := m.stickerByID(newID)
			_, otherCached := m.stickerByID(otherID)
			wantOld := mode == "wrong-set" || mode == "failed" || mode == "partial"
			wantNew := mode == "remove-readd" || mode == "newer-detail" || mode == "newer-wrong-set" || mode == "newer-archived" || mode == "replacement"
			t.Logf("cache: old=%v new=%v unrelated=%v", oldCached, newCached, otherCached)
			if oldCached != wantOld || newCached != wantNew || !otherCached { t.Errorf("unexpected cached admission") }
		})
	}
}


func TestDot33StickerHashChangeRetiresOldDocuments(t *testing.T) {
 const sid, doc = int64(91),int64(902)
 var hash atomic.Int64; hash.Store(91)
 mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
  return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
   switch in.(type) {
   case *tg.MessagesGetAllStickersRequest:
    out.(*tg.MessagesAllStickersBox).AllStickers=&tg.MessagesAllStickers{Sets:[]tg.StickerSet{{ID:sid,AccessHash:hash.Load(),Count:1}}}
   case *tg.MessagesGetStickerSetRequest:
    out.(*tg.MessagesStickerSetBox).StickerSet=&tg.MessagesStickerSet{Set:tg.StickerSet{ID:sid,AccessHash:hash.Load(),Count:1},Documents:[]tg.DocumentClass{stickerDocument(doc,"image/webp")}}
   default: return fmt.Errorf("unexpected RPC %T",in)
   };return nil
  }
 })
 m:=stickerTestManager(t,mock)
 if _,err:=m.StickerPacks(t.Context());err!=nil{t.Fatal(err)}
 if _,err:=m.Stickers(t.Context(),sid);err!=nil{t.Fatal(err)}
 if _,ok:=m.stickerByID(doc);!ok{t.Fatal("fresh loaded doc missing")}
 hash.Store(92)
 if _,err:=m.StickerPacks(t.Context());err!=nil{t.Fatal(err)}
 _,cached:=m.stickerByID(doc)
 t.Logf("old document cached after changed pack access hash = %v",cached)
 if cached{t.Error("old document admitted after changed pack identity")}
}
