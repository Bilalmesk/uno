package tg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// A sticker is sent by reference, so the whole feature rests on two things: the
// pack listing fills a cache the send reads, and a document that was never
// listed is refused rather than guessed at. These tests drive both through the
// same middleware seam the file sends use: no connection, no account.

func stickerTestManager(t *testing.T, mock telegram.Middleware) *Manager {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	client := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
	return &Manager{st: st, self: &Self{ID: 30}, client: client, dir: dir}
}

func stickerDocument(id int64, mime string, thumbs ...tg.PhotoSizeClass) *tg.Document {
	doc := &tg.Document{
		ID:            id,
		AccessHash:    id * 10,
		FileReference: []byte{byte(id), 2, 3},
		MimeType:      mime,
		Size:          900,
		Thumbs:        thumbs,
		Attributes: []tg.DocumentAttributeClass{
			&tg.DocumentAttributeImageSize{W: 512, H: 512},
			&tg.DocumentAttributeSticker{Alt: "\U0001F600"},
		},
	}
	return doc
}

func TestStickerPacksSkipsEmptySetsAndKeepsTelegramsOrder(t *testing.T) {
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			if _, ok := in.(*tg.MessagesGetAllStickersRequest); !ok {
				return fmt.Errorf("unexpected RPC %T", in)
			}
			out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
				{ID: 1, AccessHash: 11, Title: "Recent cats", Count: 3},
				// An installed pack with nothing in it: a tab that opens onto
				// an empty grid is a bug the picker must not be handed.
				{ID: 2, AccessHash: 22, Title: "Empty", Count: 0},
				{ID: 3, AccessHash: 33, Title: "Dogs", Count: 12},
				// The three sets getAllStickers returns that are not sticker
				// packs. Each is installed, so nothing but the flag says so.
				{ID: 4, AccessHash: 44, Title: "Old cats", Count: 9, Archived: true},
				{ID: 5, AccessHash: 55, Title: "Party faces", Count: 40, Emojis: true},
				{ID: 6, AccessHash: 66, Title: "Carnival", Count: 7, Masks: true},
			}}
			return nil
		}
	})
	m := stickerTestManager(t, mock)
	packs, err := m.StickerPacks(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	// An archived set, a custom-emoji set and a mask set are all installed and
	// all come back from the same call. None of them belongs in the strip.
	if len(packs) != 2 || packs[0].Title != "Recent cats" || packs[1].Title != "Dogs" {
		t.Fatalf("packs = %+v; want the two real sticker packs in Telegram's order", packs)
	}
	for _, notAPack := range []int64{2, 4, 5, 6} {
		if _, ok := m.stickerPacks[notAPack]; ok {
			t.Fatalf("pack %d was kept in the core; it is empty, archived, emoji or a mask set", notAPack)
		}
	}
	if packs[0].Count != 3 || packs[1].Count != 12 {
		t.Fatalf("counts = %d, %d; the strip shows how many each pack holds", packs[0].Count, packs[1].Count)
	}
	// The access hash stays in the core, so the page can name a pack by id.
	if hash, ok := m.stickerPacks[1]; !ok || hash != 11 {
		t.Fatalf("pack 1 access hash = %d (found %v); want 11 kept in the core", hash, ok)
	}
}

// A pack archived between two lists leaves the picker, and its documents leave
// the core with it. A direct list of that pack afterwards is refused rather
// than answered from what the earlier list left behind - otherwise a pack the
// account put away stays listable and sendable from this process.
func TestAnArchivedPackLeavesTheCoreWithTheNextList(t *testing.T) {
	const id int64 = 5361600000000000004
	const setID int64 = 77
	archived := false
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 7, Title: "Cats", Count: 1, Archived: archived},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 7, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(id, "image/webp")},
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	if _, err := m.StickerPacks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Stickers(t.Context(), setID); err != nil {
		t.Fatalf("the installed pack could not be listed: %v", err)
	}
	if _, ok := m.stickerByID(id); !ok {
		t.Fatal("the listed pack's document is not in the core")
	}

	// The account archives the pack, and the next list says so.
	archived = true
	if _, err := m.StickerPacks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Stickers(t.Context(), setID); err == nil {
		t.Fatal("an archived pack was listed from the core")
	}
	if _, ok := m.stickerByID(id); ok {
		t.Fatal("the archived pack's document stayed in the core")
	}
}

// A file reference ages. A session that listed a pack yesterday sends from it
// today holding a dead one, and the send fails with the raw error rather than
// doing anything about it. The pack is listed again once and the send retried
// with the live reference - and a refresh that answers with the same reference
// is not retried at all, or a dead one would loop.
func TestSendStickerRefreshesADeadReferenceOnce(t *testing.T) {
	const id int64 = 5361600000000000009
	const setID int64 = 91
	var sends, listings int
	ref := []byte("dead")
	// The first send is refused for a dead reference; after that only an
	// explicit failAll refuses one, which is the no-loop case below.
	failAll := false
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 9, Title: "Cats", Count: 1},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				listings++
				doc := stickerDocument(id, "image/webp")
				doc.FileReference = ref
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 9, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{doc},
				}
				return nil
			case *tg.MessagesSendMediaRequest:
				sends++
				if failAll || sends == 1 {
					return &tgerr.Error{Code: 400, Type: "FILE_REFERENCE_EXPIRED", Message: "FILE_REFERENCE_EXPIRED"}
				}
				out.(*tg.UpdatesBox).Updates = &tg.Updates{}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:32", ID: 32, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StickerPacks(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Stickers(t.Context(), setID); err != nil {
		t.Fatal(err)
	}
	if listings != 1 {
		t.Fatalf("pack listings = %d before the send; want 1", listings)
	}

	// The reference the core holds is dead, and the pack now answers with a live
	// one: the send is refused once, the pack is listed again, the retry goes.
	ref = []byte("live")
	if _, err := m.SendSticker(t.Context(), "user:32", id, false); err != nil {
		t.Fatalf("the send did not survive a dead reference: %v", err)
	}
	if sends != 2 {
		t.Fatalf("sends = %d; want the refused one and exactly one retry", sends)
	}
	if listings != 2 {
		t.Fatalf("pack listings = %d; want the first and exactly one refresh", listings)
	}

	// Now the pack answers with the reference the core already holds. The send
	// is refused and the refresh changes nothing, so there is no retry: the
	// error is reported instead of looping on the same refusal.
	failAll = true
	if _, err := m.SendSticker(t.Context(), "user:32", id, false); err == nil {
		t.Fatal("a send with an unchanged reference was retried; it must report the refusal")
	}
	if sends != 3 {
		t.Fatalf("sends = %d; want exactly one more, with no retry after it", sends)
	}
	if listings != 3 {
		t.Fatalf("pack listings = %d; want exactly one refresh", listings)
	}
}

func TestStickersCachesDocumentsSoASendNeedsNoHash(t *testing.T) {
	const first, second int64 = 5361600000000000001, 5361600000000000002
	var sent *tg.InputMediaDocument
	var uploads int
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch req := in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: second, AccessHash: 70, Title: "Cats", Count: 2},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				set, ok := req.Stickerset.(*tg.InputStickerSetID)
				if !ok || set.ID != second || set.AccessHash != 70 {
					return fmt.Errorf("asked for %#v; want the second pack with the hash the listing kept", req.Stickerset)
				}
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set: tg.StickerSet{ID: second, AccessHash: 70, Title: "Cats", Count: 2},
					Documents: []tg.DocumentClass{
						stickerDocument(first, "image/webp", &tg.PhotoSize{Type: "m", W: 128, H: 128, Size: 300}),
						stickerDocument(second, "application/x-tgsticker"),
					},
				}
				return nil
			case *tg.UploadSaveFilePartRequest:
				uploads++
				return fmt.Errorf("a sticker is not uploaded")
			case *tg.MessagesSendMediaRequest:
				media, ok := req.Media.(*tg.InputMediaDocument)
				if !ok {
					return fmt.Errorf("sent %T; a sticker goes as a document reference", req.Media)
				}
				if req.Message != "" {
					return fmt.Errorf("caption = %q; a sticker carries no text", req.Message)
				}
				sent = media
				out.(*tg.UpdatesBox).Updates = &tg.Updates{}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:31", ID: 31, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	packs, err := m.StickerPacks(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(packs)
	var listed []struct {
		ID string `json:"id"`
	}
	if err != nil || json.Unmarshal(raw, &listed) != nil || len(listed) != 1 || listed[0].ID != "5361600000000000002" {
		t.Fatalf("pack IDs: %s", raw)
	}
	stickers, err := m.Stickers(t.Context(), second)
	if err != nil {
		t.Fatal(err)
	}
	if len(stickers) != 2 {
		t.Fatalf("stickers = %d; want both documents", len(stickers))
	}
	if stickers[0].Kind != "sticker" || stickers[0].ThumbType != "m" || stickers[0].Alt != "\U0001F600" {
		t.Fatalf("first sticker = %+v; want a sticker with its thumbnail size and emoji", stickers[0])
	}
	if stickers[1].ThumbType != "" {
		t.Fatalf("animated sticker thumb = %q; want none, so the preview refuses instead of fetching 900 bytes of lottie", stickers[1].ThumbType)
	}

	for _, id := range []int64{first, second} {
		sent = nil
		if _, err := m.SendSticker(t.Context(), "user:31", id, false); err != nil {
			t.Fatal(err)
		}
		if sent == nil {
			t.Fatal("no send was made")
		}
		doc, ok := sent.ID.(*tg.InputDocument)
		if !ok || doc.ID != id || doc.AccessHash != id*10 {
			t.Fatalf("sent %#v; want document %d with its access hash", sent.ID, id)
		}
		if len(doc.FileReference) != 3 || doc.FileReference[0] != byte(id) {
			t.Fatalf("file reference = %v; the send must carry the listed one", doc.FileReference)
		}
	}
	if uploads != 0 {
		t.Fatalf("uploads = %d; a sticker the account owns is never uploaded", uploads)
	}
}

func TestSendStickerRefusesADocumentItNeverListed(t *testing.T) {
	calls := 0
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			calls++
			return fmt.Errorf("unexpected RPC %T", in)
		}
	})
	m := stickerTestManager(t, mock)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:31", ID: 31, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	_, err := m.SendSticker(t.Context(), "user:31", 999, false)
	if !errors.Is(err, ErrStickerNotLoaded) {
		t.Fatalf("err = %v; want ErrStickerNotLoaded", err)
	}
	if calls != 0 {
		t.Fatalf("RPCs = %d; an unlisted document is refused before anything is asked", calls)
	}
}

func TestStickerPreviewRefusesAnAnimatedStickerWithNoThumb(t *testing.T) {
	m := stickerTestManager(t, telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			return fmt.Errorf("unexpected RPC %T", in)
		}
	}))
	m.stickers = map[int64]MediaInfo{
		102: {Kind: "sticker", DocID: 102, AccessHash: 1020, FileRef: "AQID", Mime: "application/x-tgsticker"},
	}
	_, _, err := m.StickerPreview(t.Context(), 102)
	if !errors.Is(err, ErrNoStickerPreview) {
		t.Fatalf("err = %v; want ErrNoStickerPreview: a .tgs does not draw in an <img>", err)
	}
}

// The two orderings below are the lifecycle risks Dot named on #839. A sticker
// answer is a snapshot of the pack at the moment Telegram built it, and the
// account can change while it is in flight: a list that retires a pack, a list
// that drops one pack and gains another, a pack retired and installed again.
// Each test holds one answer in the middleware while a newer truth is written,
// then releases it: the older answer must not reverse the newer state.

// A detail answer that comes back after a list retired its pack must not put
// that pack's documents back. The retirement is the newer state, and the
// documents of a pack the account has put away are neither drawn nor sendable.
func TestAHeldDetailAnswerCannotReviveARetiredPack(t *testing.T) {
	const id int64 = 5361600000000000021
	const setID int64 = 121
	var archived atomic.Bool
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 5, Title: "Cats", Count: 1, Archived: archived.Load()},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				once.Do(func() { close(entered) })
				<-release
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 5, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(id, "image/webp")},
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if err := m.st.UpsertPeer(store.Peer{Key: "user:32", ID: 32, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}

	// The pack's documents are requested, and the answer is held.
	errc := make(chan error, 1)
	go func() {
		_, err := m.Stickers(ctx, setID)
		errc <- err
	}()
	<-entered
	// The account archives the pack while the answer is in flight, and the list
	// that says so is written.
	archived.Store(true)
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	close(release)
	if err := <-errc; err == nil {
		t.Fatal("a held detail answer for a retired pack was accepted")
	}
	if _, ok := m.stickerByID(id); ok {
		t.Fatal("a held detail answer put a retired pack's document back in the core")
	}
	if _, err := m.SendSticker(ctx, "user:32", id, false); !errors.Is(err, ErrStickerNotLoaded) {
		t.Fatalf("err = %v; want ErrStickerNotLoaded: the pack is retired, so its document is not sendable", err)
	}
}

// Two lists can be in flight at once. The one admitted first can answer last,
// and it then describes an older account: writing it would put back a pack the
// newer list dropped. The older caller still gets the answer it asked for.
func TestAHeldOlderListDoesNotUndoANewerOne(t *testing.T) {
	const dropped, kept int64 = 131, 132
	var calls atomic.Int32
	entered := make(chan struct{})
	release := make(chan struct{})
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			if _, ok := in.(*tg.MessagesGetAllStickersRequest); !ok {
				return fmt.Errorf("unexpected RPC %T", in)
			}
			if calls.Add(1) == 1 {
				close(entered)
				<-release
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: dropped, AccessHash: 1, Title: "Before", Count: 2},
				}}
				return nil
			}
			out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
				{ID: kept, AccessHash: 2, Title: "After", Count: 1},
			}}
			return nil
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()

	type answer struct {
		packs []StickerPack
		err   error
	}
	first := make(chan answer, 1)
	go func() {
		packs, err := m.StickerPacks(ctx)
		first <- answer{packs, err}
	}()
	<-entered
	// The newer list answers and is written while the older one is held.
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	close(release)
	got := <-first
	if got.err != nil {
		t.Fatal(got.err)
	}
	if len(got.packs) != 1 || got.packs[0].Title != "Before" {
		t.Fatalf("the older list answered %+v; its own caller still gets what it asked for", got.packs)
	}
	m.stickerMu.Lock()
	defer m.stickerMu.Unlock()
	if _, back := m.stickerPacks[dropped]; back {
		t.Fatal("a held older list put back the pack the newer list dropped")
	}
	if hash, ok := m.stickerPacks[kept]; !ok || hash != 2 {
		t.Fatalf("pack %d access hash = %d (found %v); want the newer list's 2", kept, hash, ok)
	}
}

// A pack can be retired and installed again while a detail answer for it is in
// flight. The answer then describes the pack as it was before both moves, so it
// is not evidence about the pack that is installed now - even though the pack is
// eligible again under the same access hash.
func TestAHeldDetailCannotWriteAfterItsPackIsRetiredAndReinstalled(t *testing.T) {
	const oldDoc, newDoc int64 = 5361600000000000031, 5361600000000000032
	const setID int64 = 141
	var archived atomic.Bool
	var details atomic.Int32
	entered := make(chan struct{})
	release := make(chan struct{})
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 6, Title: "Cats", Count: 1, Archived: archived.Load()},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				if details.Add(1) == 1 {
					close(entered)
					<-release
					out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
						Set:       tg.StickerSet{ID: setID, AccessHash: 6, Title: "Cats", Count: 1},
						Documents: []tg.DocumentClass{stickerDocument(oldDoc, "image/webp")},
					}
					return nil
				}
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 6, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(newDoc, "image/webp")},
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if err := m.st.UpsertPeer(store.Peer{Key: "user:32", ID: 32, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	errc := make(chan error, 1)
	go func() {
		_, err := m.Stickers(ctx, setID)
		errc <- err
	}()
	<-entered
	// The pack is put away and installed again, and the access hash does not
	// move: only the two lists say the pack is a different one now.
	archived.Store(true)
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	archived.Store(false)
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	// The reinstalled pack answers a fresh request, so a newer answer for this
	// same pack has been written before the held one lands. The held answer is
	// then stale as well as admitted for a pack that moved, and it must still be
	// refused rather than handed back as if it were current.
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatalf("the reinstalled pack could not be listed: %v", err)
	}
	if _, ok := m.stickerByID(newDoc); !ok {
		t.Fatal("the reinstalled pack's own document is not in the core")
	}
	close(release)
	if err := <-errc; err == nil {
		t.Fatal("a detail answer admitted before its pack was retired and reinstalled was accepted")
	}
	if _, ok := m.stickerByID(oldDoc); ok {
		t.Fatal("a held detail answer cached a document from before the pack was reinstalled")
	}
	if _, ok := m.stickerByID(newDoc); !ok {
		t.Fatal("a held detail answer removed the reinstalled pack's document")
	}
	if _, err := m.SendSticker(ctx, "user:32", oldDoc, false); !errors.Is(err, ErrStickerNotLoaded) {
		t.Fatalf("err = %v; want ErrStickerNotLoaded: that document is not in the pack any more", err)
	}
}

// A complete detail answer is the whole truth about its pack, so a document it
// leaves out was removed from the pack and must leave the core with it.
// Otherwise the picker draws, and a send can reach, a sticker the pack no
// longer holds. An answer this process cannot read whole removes nothing, and
// no other pack is touched either way.
func TestACompleteDetailAnswerDropsTheDocumentsItOmits(t *testing.T) {
	const keptDoc, droppedDoc, otherDoc int64 = 5361600000000000041, 5361600000000000042, 5361600000000000043
	const setID, otherSet int64 = 151, 152
	docs := []tg.DocumentClass{stickerDocument(droppedDoc, "image/webp"), stickerDocument(keptDoc, "image/webp")}
	count := 2
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch req := in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 8, Title: "Cats", Count: 2},
					{ID: otherSet, AccessHash: 9, Title: "Dogs", Count: 1},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				set, ok := req.Stickerset.(*tg.InputStickerSetID)
				if !ok {
					return fmt.Errorf("asked for %#v", req.Stickerset)
				}
				if set.ID == otherSet {
					out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
						Set:       tg.StickerSet{ID: otherSet, AccessHash: 9, Title: "Dogs", Count: 1},
						Documents: []tg.DocumentClass{stickerDocument(otherDoc, "image/webp")},
					}
					return nil
				}
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 8, Title: "Cats", Count: count},
					Documents: docs,
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{setID, otherSet} {
		if _, err := m.Stickers(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []int64{droppedDoc, keptDoc, otherDoc} {
		if _, ok := m.stickerByID(id); !ok {
			t.Fatalf("document %d is not in the core after its pack was listed", id)
		}
	}

	// An answer carrying an entry that is not a document cannot be read whole,
	// so it is not evidence that anything was removed.
	docs = []tg.DocumentClass{stickerDocument(keptDoc, "image/webp"), &tg.DocumentEmpty{ID: droppedDoc}}
	count = 2
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.stickerByID(droppedDoc); !ok {
		t.Fatal("an incomplete answer removed a document from the core")
	}

	// The pack really does lose the document, and a complete answer says so.
	docs = []tg.DocumentClass{stickerDocument(keptDoc, "image/webp")}
	count = 1
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.stickerByID(droppedDoc); ok {
		t.Fatal("a complete answer that omitted a document left it in the core")
	}
	if _, ok := m.stickerByID(keptDoc); !ok {
		t.Fatal("the answer's own document is not in the core")
	}
	if _, ok := m.stickerByID(otherDoc); !ok {
		t.Fatal("replacing one pack's documents dropped another pack's")
	}
	if owner := m.stickerSet[otherDoc]; owner != otherSet {
		t.Fatalf("document %d belongs to pack %d; want %d", otherDoc, owner, otherSet)
	}
}

// Two details for the same pack can be in flight at once, and both answers are
// legitimate snapshots: the older one is just not current any more. It must not
// replace the documents the newer answer wrote - the picker would then draw, and
// a send could reach, a sticker the pack no longer holds.
func TestAHeldOlderDetailCannotReplaceNewerDocuments(t *testing.T) {
	const oldDoc, newDoc int64 = 5361600000000000051, 5361600000000000052
	const setID int64 = 161
	var details atomic.Int32
	entered := make(chan struct{})
	release := make(chan struct{})
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 10, Title: "Cats", Count: 1},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				id := newDoc
				if details.Add(1) == 1 {
					close(entered)
					<-release
					id = oldDoc
				}
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 10, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(id, "image/webp")},
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}

	type answer struct {
		stickers []MediaInfo
		err      error
	}
	older := make(chan answer, 1)
	go func() {
		stickers, err := m.Stickers(ctx, setID)
		older <- answer{stickers, err}
	}()
	<-entered
	// The newer answer for the same pack lands while the older one is held.
	fresh, err := m.Stickers(ctx, setID)
	if err != nil {
		t.Fatal(err)
	}
	if len(fresh) != 1 || fresh[0].DocID != newDoc {
		t.Fatalf("the newer detail answered %+v; want the document it returned", fresh)
	}
	if _, ok := m.stickerByID(newDoc); !ok {
		t.Fatal("the newer answer's document is not in the core")
	}
	close(release)
	got := <-older
	if got.err != nil {
		t.Fatal(got.err)
	}
	if len(got.stickers) != 1 || got.stickers[0].DocID != oldDoc {
		t.Fatalf("the older detail answered %+v; its own caller still gets what it asked for", got.stickers)
	}
	if _, ok := m.stickerByID(oldDoc); ok {
		t.Fatal("a held older detail answer replaced the newer documents in the core")
	}
	if _, ok := m.stickerByID(newDoc); !ok {
		t.Fatal("the newer answer's document left the core when the older one landed")
	}
}

// A pack id can come back with a different access hash: the account replaced the
// set under the same id. The documents cached for the old one belong to a pack
// that no longer exists, so the list drops them with it rather than only moving
// the eligibility number.
func TestAChangedAccessHashDropsThePacksCachedDocuments(t *testing.T) {
	const oldDoc, newDoc int64 = 5361600000000000061, 5361600000000000062
	const setID int64 = 171
	var hash atomic.Int64
	hash.Store(7)
	var docs atomic.Value
	docs.Store([]tg.DocumentClass{stickerDocument(oldDoc, "image/webp")})
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch req := in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: hash.Load(), Title: "Cats", Count: 1},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				set, ok := req.Stickerset.(*tg.InputStickerSetID)
				if !ok || set.AccessHash != hash.Load() {
					return fmt.Errorf("asked for %#v; want the hash the current list reported", req.Stickerset)
				}
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: hash.Load(), Title: "Cats", Count: 1},
					Documents: docs.Load().([]tg.DocumentClass),
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.stickerByID(oldDoc); !ok {
		t.Fatal("the listed pack's document is not in the core")
	}

	// The account replaces the set under the same id.
	hash.Store(8)
	docs.Store([]tg.DocumentClass{stickerDocument(newDoc, "image/webp")})
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.stickerByID(oldDoc); ok {
		t.Fatal("a changed access hash left the old pack's document in the core")
	}
	m.stickerMu.Lock()
	got := m.stickerPacks[setID]
	m.stickerMu.Unlock()
	if got != 8 {
		t.Fatalf("pack %d access hash = %d; want the new one, 8", setID, got)
	}
	// The replaced pack lists normally, and its own document is what is cached.
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.stickerByID(newDoc); !ok {
		t.Fatal("the replaced pack's document is not in the core")
	}
	if _, ok := m.stickerByID(oldDoc); ok {
		t.Fatal("the old pack's document came back with the new pack's listing")
	}
}

// The detail ticket is what stops an older answer replacing newer documents, so
// the write that records it has to happen on every successful detail answer -
// including the first one in a fresh process, where the map has never been made.
// This pins the write itself: a map that was only read would leave it nil, and
// the first successful load would panic the core.
func TestASuccessfulDetailRecordsItsTicket(t *testing.T) {
	const id int64 = 5361600000000000071
	const setID int64 = 181
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch in.(type) {
			case *tg.MessagesGetAllStickersRequest:
				out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
					{ID: setID, AccessHash: 11, Title: "Cats", Count: 1},
				}}
				return nil
			case *tg.MessagesGetStickerSetRequest:
				out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 11, Title: "Cats", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(id, "image/webp")},
				}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	m := stickerTestManager(t, mock)
	ctx := t.Context()
	if _, err := m.StickerPacks(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Stickers(ctx, setID); err != nil {
		t.Fatalf("the first successful detail answer failed: %v", err)
	}
	m.stickerMu.Lock()
	written, ok := m.stickerDetailApplied[setID]
	m.stickerMu.Unlock()
	if !ok || written == 0 {
		t.Fatal("a successful detail answer did not record its ticket for the pack")
	}
	if _, ok := m.stickerByID(id); !ok {
		t.Fatal("a successful detail answer did not cache the pack's document")
	}
}

// An older answer that is also invalid must not be allowed to retire anything.
// A detail answer can come back saying its pack is archived, or naming a set
// that is not the one asked for; both are reasons to refuse the answer. But if a
// newer valid answer for the same pack has already been written, that refusal
// must not take the pack away with it - which is what happened when the
// ordering check ran after the retirement.
func TestAStaleInvalidDetailCannotRetireANewerPacksDocuments(t *testing.T) {
	const docID int64 = 5361600000000000081
	const setID int64 = 191
	cases := []struct {
		name  string
		older func() *tg.MessagesStickerSet
	}{
		{
			name: "archived",
			older: func() *tg.MessagesStickerSet {
				return &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID, AccessHash: 12, Title: "Cats", Count: 1, Archived: true},
					Documents: []tg.DocumentClass{stickerDocument(docID, "image/webp")},
				}
			},
		},
		{
			name: "another set",
			older: func() *tg.MessagesStickerSet {
				return &tg.MessagesStickerSet{
					Set:       tg.StickerSet{ID: setID + 1000, AccessHash: 12, Title: "Elsewhere", Count: 1},
					Documents: []tg.DocumentClass{stickerDocument(docID, "image/webp")},
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var details atomic.Int32
			entered := make(chan struct{})
			release := make(chan struct{})
			mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
				return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
					switch in.(type) {
					case *tg.MessagesGetAllStickersRequest:
						out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
							{ID: setID, AccessHash: 12, Title: "Cats", Count: 1},
						}}
						return nil
					case *tg.MessagesGetStickerSetRequest:
						if details.Add(1) == 1 {
							close(entered)
							<-release
							out.(*tg.MessagesStickerSetBox).StickerSet = tc.older()
							return nil
						}
						out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
							Set:       tg.StickerSet{ID: setID, AccessHash: 12, Title: "Cats", Count: 1},
							Documents: []tg.DocumentClass{stickerDocument(docID, "image/webp")},
						}
						return nil
					default:
						return fmt.Errorf("unexpected RPC %T", in)
					}
				}
			})
			m := stickerTestManager(t, mock)
			ctx := t.Context()
			if _, err := m.StickerPacks(ctx); err != nil {
				t.Fatal(err)
			}
			type answer struct{ err error }
			older := make(chan answer, 1)
			go func() {
				_, err := m.Stickers(ctx, setID)
				older <- answer{err}
			}()
			<-entered
			// A newer, valid answer for the same pack lands and is written.
			if _, err := m.Stickers(ctx, setID); err != nil {
				t.Fatalf("the newer valid answer was refused: %v", err)
			}
			if _, ok := m.stickerByID(docID); !ok {
				t.Fatal("the newer valid answer did not cache its document")
			}
			close(release)
			got := <-older
			if got.err == nil {
				t.Fatal("a stale invalid answer was accepted")
			}
			if _, ok := m.stickerByID(docID); !ok {
				t.Fatal("a stale invalid answer retired the document a newer valid answer had just cached")
			}
			m.stickerMu.Lock()
			hash, listed := m.stickerPacks[setID]
			m.stickerMu.Unlock()
			if !listed || hash != 12 {
				t.Fatalf("pack %d is no longer listed with its hash (%d, found %v); a stale answer retired it", setID, hash, listed)
			}
		})
	}
}

// The retry after a refresh is a second send to Telegram, so it may only happen
// while the send it repeats is still wanted and still possible. The refresh is a
// round trip of its own: the caller can cancel it, and the session can be retired
// under it. Neither state may produce a second send, and both are checked
// immediately before the retry rather than only before the refresh.
func TestADeadReferenceIsNotRetriedOnceTheSendIsNoLongerWanted(t *testing.T) {
	const id int64 = 5361600000000000091
	const setID int64 = 201
	type result struct {
		sends int
		err   error
	}
	run := func(t *testing.T, move func(m *Manager, cancel context.CancelFunc)) result {
		t.Helper()
		var sends atomic.Int32
		var listings atomic.Int32
		entered := make(chan struct{})
		release := make(chan struct{})
		var once sync.Once
		mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				switch in.(type) {
				case *tg.MessagesGetAllStickersRequest:
					out.(*tg.MessagesAllStickersBox).AllStickers = &tg.MessagesAllStickers{Sets: []tg.StickerSet{
						{ID: setID, AccessHash: 13, Title: "Cats", Count: 1},
					}}
					return nil
				case *tg.MessagesGetStickerSetRequest:
					if listings.Add(1) == 1 {
						// The initial detail, answered at once: the reference it
						// gives is the dead one the send is refused for.
						out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
							Set:       tg.StickerSet{ID: setID, AccessHash: 13, Title: "Cats", Count: 1},
							Documents: []tg.DocumentClass{stickerDocument(id, "image/webp")},
						}
						return nil
					}
					// The refresh, held so the world can move under it.
					once.Do(func() { close(entered) })
					<-release
					doc := stickerDocument(id, "image/webp")
					doc.FileReference = []byte("live")
					out.(*tg.MessagesStickerSetBox).StickerSet = &tg.MessagesStickerSet{
						Set:       tg.StickerSet{ID: setID, AccessHash: 13, Title: "Cats", Count: 1},
						Documents: []tg.DocumentClass{doc},
					}
					return nil
				case *tg.MessagesSendMediaRequest:
					// Only the first attempt is refused. A second send would
					// succeed, so a retry that must not happen shows up as a
					// success instead of as another error.
					if sends.Add(1) == 1 {
						return &tgerr.Error{Code: 400, Type: "FILE_REFERENCE_EXPIRED", Message: "FILE_REFERENCE_EXPIRED"}
					}
					out.(*tg.UpdatesBox).Updates = &tg.Updates{}
					return nil
				default:
					return fmt.Errorf("unexpected RPC %T", in)
				}
			}
		})
		m := stickerTestManager(t, mock)
		if err := m.st.UpsertPeer(store.Peer{Key: "user:32", ID: 32, Kind: store.KindUser, AccessHash: 17}); err != nil {
			t.Fatal(err)
		}
		if _, err := m.StickerPacks(t.Context()); err != nil {
			t.Fatal(err)
		}
		if _, err := m.Stickers(t.Context(), setID); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		errc := make(chan error, 1)
		go func() {
			_, err := m.SendSticker(ctx, "user:32", id, false)
			errc <- err
		}()
		select {
		case <-entered:
		case <-time.After(10 * time.Second):
			t.Fatal("the send never reached the refresh")
		}
		move(m, cancel)
		close(release)
		var err error
		select {
		case err = <-errc:
		case <-time.After(10 * time.Second):
			t.Fatal("the send did not return after the refresh was released")
		}
		// The count is read only after the send has returned, so a second send
		// cannot slip past it.
		return result{sends: int(sends.Load()), err: err}
	}

	t.Run("caller cancelled", func(t *testing.T) {
		got := run(t, func(_ *Manager, cancel context.CancelFunc) { cancel() })
		if got.sends != 1 {
			t.Fatalf("sends = %d; want only the refused one, with no retry once the caller cancelled", got.sends)
		}
		if got.err == nil {
			t.Fatal("the send reported success after the caller cancelled")
		}
	})

	t.Run("session retired", func(t *testing.T) {
		got := run(t, func(m *Manager, _ context.CancelFunc) {
			// The session is retired while the refresh is held: the client the
			// first attempt used is no longer the manager's.
			m.mu.Lock()
			m.client = nil
			m.mu.Unlock()
		})
		if got.sends != 1 {
			t.Fatalf("sends = %d; want only the refused one, with no retry on a retired session", got.sends)
		}
		if got.err == nil {
			t.Fatal("the send reported success on a session that had been retired")
		}
	})
}
