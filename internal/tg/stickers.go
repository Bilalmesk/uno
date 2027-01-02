package tg

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Stickers in the composer.
//
// Installed packs, recent and favorite stickers, sticker search and saved GIFs
// share the preview cache and the same send-by-reference path.
//
// The access hash and the file reference never leave the core, the same split
// custom emoji use: the page asks for a pack by id and for a sticker by
// document id, and the core holds what Telegram requires to fetch it.

// ErrStickerNotLoaded means the page asked to send a document this process has
// never listed. The picker lists a pack before it draws it, so the only ways
// here are a restarted core or a page that invented an id; both are answered by
// listing the pack again rather than by a request to Telegram that cannot be
// built.
var ErrStickerNotLoaded = errors.New("that sticker is not loaded any more, open its pack again")

// ErrNoStickerPreview means a document carries neither a thumbnail nor a
// picture the page can draw: an animated sticker Telegram sent without a static
// preview. It is a state, not a failure of the request.
var ErrNoStickerPreview = errors.New("this sticker has no preview")

// stickerCacheLimit bounds the resolved-document map, the way the custom emoji
// cache is bounded: an entry is a few hundred bytes, and a session that browses
// many packs would otherwise keep every one of them for its lifetime.
const stickerCacheLimit = 4096

// StickerPack is one installed set, as the picker's pack strip draws it.
type StickerPack struct {
	ID    int64  `json:"id,string"`
	Title string `json:"title"`
	Count int    `json:"count"`
}

// stickerInfo turns a sticker document into what the page needs. The thumbnail
// is named by its size, which is what fileLocation needs to fetch the preview
// instead of the sticker: a .tgs or a .webm does not draw in an <img>, and
// downloading a whole animated sticker to fill a 70px cell would be wrong even
// if it did.
func stickerInfo(doc *tg.Document) MediaInfo {
	info := MediaInfo{
		Kind:       "sticker",
		DocID:      doc.ID,
		AccessHash: doc.AccessHash,
		FileRef:    base64.StdEncoding.EncodeToString(doc.FileReference),
		DC:         doc.DCID,
		Size:       doc.Size,
		Mime:       doc.MimeType,
	}
	for _, t := range doc.Thumbs {
		if kind, _, _, _ := downloadedPhotoSize(t); kind != "" {
			info.ThumbType = kind
			break
		}
	}
	for _, a := range doc.Attributes {
		switch at := a.(type) {
		case *tg.DocumentAttributeImageSize:
			info.W, info.H = at.W, at.H
		case *tg.DocumentAttributeVideo:
			info.W, info.H = at.W, at.H
		case *tg.DocumentAttributeSticker:
			// The emoji is the sticker's own label, and the only name a screen
			// reader can be given: Telegram titles the pack, never one sticker.
			info.Alt = at.Alt
		}
	}
	return info
}

// StickerPacks lists the installed packs in Telegram's own order, which puts
// the recently used ones first. Empty sets are dropped: a pack with no
// documents draws as an empty grid, and a tab that opens onto nothing reads as
// a bug rather than as a pack with nothing in it.
func (m *Manager) StickerPacks(ctx context.Context) ([]StickerPack, error) {
	client := m.connectedClient()
	if client == nil {
		return nil, ErrUploadOffline
	}
	// The listing takes a ticket when it starts, and only the newest ticket is
	// written: two lists can be in flight at once (the picker refreshing while a
	// page loads a pack), and the slower answer is the older truth.
	m.stickerMu.Lock()
	m.stickerSeq++
	seq := m.stickerSeq
	m.stickerMu.Unlock()
	res, err := client.API().MessagesGetAllStickers(ctx, 0)
	if err != nil {
		return nil, humanError(err)
	}
	var sets []tg.StickerSet
	switch v := res.(type) {
	case *tg.MessagesAllStickers:
		sets = v.Sets
	case *tg.MessagesAllStickersNotModified:
		// Telegram answers this to a hash the client sent, and this one always
		// sends zero, so an empty list here is the honest answer, not an error.
		return nil, nil
	default:
		return nil, fmt.Errorf("Telegram answered the sticker list with %T", res)
	}
	out := make([]StickerPack, 0, len(sets))
	eligible := make(map[int64]int64, len(sets))
	for _, s := range sets {
		// getAllStickers answers with every installed set of every type, not
		// only stickers. Archived is the account's own archive for having too
		// many saved packs, Emojis is a custom-emoji set that belongs in the
		// emoji picker, and Masks is the legacy mask type. None of the three is
		// a sticker pack: drawing one in the strip puts a pack there under its
		// own title whose cells send a document that is not a sticker.
		if s.Count == 0 || s.Archived || s.Emojis || s.Masks {
			continue
		}
		// The pack's access hash stays here, so the page can name a pack by
		// its id alone.
		eligible[s.ID] = s.AccessHash
		out = append(out, StickerPack{ID: s.ID, Title: s.Title, Count: s.Count})
	}
	m.stickerMu.Lock()
	if seq < m.stickerApplied {
		// A newer list answered first and has already been written. This answer
		// describes an older state of the account, so its caller still gets it
		// but the core keeps what the newer list said.
		m.stickerMu.Unlock()
		return out, nil
	}
	m.stickerApplied = seq
	// A successful list is the whole truth about what is installed, so it
	// replaces the map rather than adding to it - and the documents of a pack
	// that is no longer in it are retired with it. Otherwise a pack archived
	// between two lists stays listable and sendable from this process.
	for setID := range m.stickerPacks {
		if _, still := eligible[setID]; !still {
			m.retireStickerPack(setID)
		}
	}
	// A pack that is new to the map, or whose access hash moved, is a different
	// pack from the one an in-flight detail request asked about. A new one only
	// moves its eligibility number; a moved access hash is a different pack
	// under the same id, so the documents cached for the old one go too.
	for setID, hash := range eligible {
		old, was := m.stickerPacks[setID]
		switch {
		case !was:
			m.bumpStickerGen(setID)
		case old != hash:
			m.retireStickerPack(setID)
		}
	}
	m.stickerPacks = eligible
	m.stickerMu.Unlock()
	return out, nil
}

// retireStickerPack forgets a pack's documents and the set they came from. The
// caller holds stickerMu.
func (m *Manager) retireStickerPack(setID int64) {
	for docID, owner := range m.stickerSet {
		if owner != setID {
			continue
		}
		delete(m.stickerSet, docID)
		delete(m.stickers, docID)
	}
	m.bumpStickerGen(setID)
}

// bumpStickerGen records that a pack's eligibility moved, so a detail answer
// admitted before the move is refused when it comes back. The caller holds
// stickerMu.
func (m *Manager) bumpStickerGen(setID int64) {
	if m.stickerGen == nil {
		m.stickerGen = make(map[int64]uint64, 4)
	}
	m.stickerGenSeq++
	m.stickerGen[setID] = m.stickerGenSeq
}

// Stickers loads one pack's documents and remembers them, so a preview and a
// send both cost no further request. The result is metadata only: the page asks
// for the pictures separately, in one budgeted batch.
func (m *Manager) Stickers(ctx context.Context, setID int64) ([]MediaInfo, error) {
	if setID <= 0 {
		return nil, errors.New("no sticker pack was named")
	}
	// The request is admitted with the pack's access hash and its eligibility
	// number. Both are checked again under stickerMu just before anything is
	// written, because an answer can come back after a list retired this pack,
	// or retired it and installed it again: the documents of the pack that was
	// asked for are then not the documents of the pack that is installed now.
	m.stickerMu.Lock()
	hash, known := m.stickerPacks[setID]
	gen := m.stickerGen[setID]
	m.stickerMu.Unlock()
	if !known {
		// A page open before the core restarted names a pack this process has
		// not listed. Listing is one call and answers it.
		if _, err := m.StickerPacks(ctx); err != nil {
			return nil, err
		}
		m.stickerMu.Lock()
		hash, known = m.stickerPacks[setID]
		gen = m.stickerGen[setID]
		m.stickerMu.Unlock()
		if !known {
			return nil, errors.New("that sticker pack is not installed")
		}
	}
	client := m.connectedClient()
	if client == nil {
		return nil, ErrUploadOffline
	}
	// The request also takes a ticket. Two details for the same pack can be in
	// flight at once (a preview refreshing while the picker reloads), and the
	// newer answer is the pack's current documents: the older one must not
	// replace them when it finally lands.
	m.stickerMu.Lock()
	m.stickerDetailSeq++
	ticket := m.stickerDetailSeq
	m.stickerMu.Unlock()
	res, err := client.API().MessagesGetStickerSet(ctx, &tg.MessagesGetStickerSetRequest{
		Stickerset: &tg.InputStickerSetID{ID: setID, AccessHash: hash},
		Hash:       0,
	})
	if err != nil {
		return nil, humanError(err)
	}
	set, ok := res.(*tg.MessagesStickerSet)
	if !ok || set == nil {
		return nil, fmt.Errorf("Telegram answered the sticker pack with %T", res)
	}
	out := make([]MediaInfo, 0, len(set.Documents))
	resolved := make(map[int64]MediaInfo, len(set.Documents))
	complete := len(set.Documents) > 0
	for _, d := range set.Documents {
		doc, ok := d.(*tg.Document)
		if !ok || doc == nil || doc.ID == 0 {
			// An entry that is not a document (Telegram answers documentEmpty
			// for a document it no longer holds) makes the answer one this
			// process cannot read whole, so it may not be used to remove
			// anything.
			complete = false
			continue
		}
		info := stickerInfo(doc)
		resolved[doc.ID] = info
		out = append(out, info)
	}
	if len(resolved) != len(set.Documents) || (set.Set.Count > 0 && len(resolved) != set.Set.Count) {
		complete = false
	}
	// Everything from here to the end of the write is one critical section: the
	// state the answer was admitted under is checked, and the documents are
	// written, without unlocking in between. A list that ran between the two
	// would otherwise be able to retire this pack after the check had passed.
	m.stickerMu.Lock()
	// The pack's identity comes first and changes nothing: an answer admitted for
	// a pack that has since been retired, reinstalled or replaced is refused
	// whether or not it is also stale, which is what the retirement ordering
	// expects to see.
	current, still := m.stickerPacks[setID]
	if !still || current != hash || m.stickerGen[setID] != gen {
		m.stickerMu.Unlock()
		return nil, fmt.Errorf("pack %d changed while its stickers were loading, open it again", setID)
	}
	// Then the ordering, still before anything that can change the core. A newer
	// answer for this same pack has already been written, so this one describes
	// the pack as it was before that answer: it may neither write its documents
	// nor retire the pack. A stale answer that says "archived", or that answers
	// for another set, would otherwise take away a pack a newer valid answer has
	// just loaded.
	if ticket < m.stickerDetailApplied[setID] {
		m.stickerMu.Unlock()
		if set.Set.ID != setID || set.Set.Archived || set.Set.Emojis || set.Set.Masks {
			return nil, fmt.Errorf("an older answer for pack %d arrived after a newer one, open it again", setID)
		}
		// A stale but valid answer for the pack that is still the one admitted
		// goes back to its own caller, which asked for it; the core keeps the
		// newer documents.
		return out, nil
	}
	// The answer also has to be a sticker pack at all: one archived, turned into
	// a custom-emoji set or dropped between the list and this call is not
	// something to draw or send from.
	if set.Set.ID != setID || set.Set.Archived || set.Set.Emojis || set.Set.Masks {
		m.retireStickerPack(setID)
		delete(m.stickerPacks, setID)
		m.stickerMu.Unlock()
		return nil, fmt.Errorf("pack %d is no longer an installed sticker pack", setID)
	}
	m.cacheStickerList(setID, ticket, resolved, complete)
	m.stickerMu.Unlock()
	return out, nil
}

// Caller holds stickerMu. The last list that supplied a document owns its refresh.
func (m *Manager) cacheStickerList(setID int64, ticket uint64, resolved map[int64]MediaInfo, complete bool) {
	if m.stickerDetailApplied == nil {
		m.stickerDetailApplied = make(map[int64]uint64, 4)
	}
	m.stickerDetailApplied[setID] = ticket
	if m.stickers == nil {
		m.stickers = make(map[int64]MediaInfo, len(resolved))
	}
	if m.stickerSet == nil {
		m.stickerSet = make(map[int64]int64, len(resolved))
	}
	if len(m.stickers)+len(resolved) > stickerCacheLimit {
		m.stickers = make(map[int64]MediaInfo, len(resolved))
		m.stickerSet = make(map[int64]int64, len(resolved))
	}
	if complete {
		// A complete answer is the whole truth about this pack, so the pack's
		// documents become exactly these: one the answer leaves out was removed
		// from the pack, and keeping it would draw and send a sticker the pack
		// no longer holds. Other packs are untouched.
		for docID, owner := range m.stickerSet {
			if owner != setID {
				continue
			}
			if _, kept := resolved[docID]; kept {
				continue
			}
			delete(m.stickerSet, docID)
			delete(m.stickers, docID)
		}
	}
	for id, info := range resolved {
		m.stickers[id] = info
		m.stickerSet[id] = setID
	}
}

// stickerByID answers from the cache the last listed pack filled.
func (m *Manager) stickerByID(id int64) (MediaInfo, bool) {
	m.stickerMu.Lock()
	defer m.stickerMu.Unlock()
	info, ok := m.stickers[id]
	return info, ok
}

// StickerPreview makes sure one sticker's picture is on disk and returns its
// path and mime. A sticker with a thumbnail is fetched as its thumbnail; a
// static one without is the picture itself.
func (m *Manager) StickerPreview(ctx context.Context, id int64) (string, string, error) {
	info, ok := m.stickerByID(id)
	if !ok {
		return "", "", ErrStickerNotLoaded
	}
	thumb := info.ThumbType != ""
	if !thumb && info.Mime != "image/webp" && info.Mime != "image/png" && info.Mime != "image/jpeg" {
		return "", "", ErrNoStickerPreview
	}
	cacheID := fmt.Sprintf("sticker:%d:%s", id, cacheTag(thumb))
	if path, ok := m.st.MediaPath(cacheID); ok {
		if _, err := os.Stat(path); err == nil {
			return path, mimeFor(info, path, thumb), nil
		}
	}
	dir := filepath.Join(m.dir, "stickers")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	ext := extFor(info)
	if thumb {
		// A thumbnail is a picture in its own right, and its format follows
		// the bytes rather than the document: mimeFor detects it on the way
		// out, so the extension here only has to be unique per sticker.
		ext = ".thumb"
	}
	path := filepath.Join(dir, fmt.Sprintf("%d%s", id, ext))
	if err := m.downloadSticker(ctx, info, path, thumb); err != nil {
		// A file reference expires, and the cached document then keeps a dead
		// one: list its pack again once, the way a stale preview is refreshed.
		m.stickerMu.Lock()
		setID := m.stickerSet[id]
		m.stickerMu.Unlock()
		if setID == 0 {
			return "", "", humanError(err)
		}
		if _, rerr := m.pickerDocuments(ctx, setID); rerr != nil {
			return "", "", humanError(rerr)
		}
		fresh, ok := m.stickerByID(id)
		if !ok {
			return "", "", humanError(err)
		}
		if derr := m.downloadSticker(ctx, fresh, path, thumb); derr != nil {
			return "", "", humanError(derr)
		}
		info = fresh
	}
	mime := mimeFor(info, path, thumb)
	var size int64
	if st, serr := os.Stat(path); serr == nil {
		size = st.Size()
	}
	_ = m.st.SetMediaPath(cacheID, path, mime, size)
	return path, mime, nil
}

// downloadSticker fetches one resolved document, or its thumbnail, to path.
func (m *Manager) downloadSticker(ctx context.Context, info MediaInfo, path string, thumb bool) error {
	loc, err := fileLocation(info, thumb)
	if err != nil {
		return err
	}
	build, err := m.mediaDownloader()
	if err != nil {
		return err
	}
	builder, err := build(loc)
	if err != nil {
		return err
	}
	if _, err := builder.ToPath(ctx, path); err != nil {
		return err
	}
	return nil
}

// refreshSticker lists the pack a sticker belongs to again, so the document it
// answers with carries a live file reference. It reports false when the pack is
// unknown or the listing fails: the caller has an error of its own to report.
func (m *Manager) refreshSticker(ctx context.Context, id int64) (MediaInfo, bool) {
	m.stickerMu.Lock()
	setID := m.stickerSet[id]
	m.stickerMu.Unlock()
	if setID == 0 {
		return MediaInfo{}, false
	}
	list, err := m.pickerDocuments(ctx, setID)
	if err != nil {
		return MediaInfo{}, false
	}
	// The document has to be in the answer this refresh actually received. A
	// partial answer that leaves it out says nothing about it, and the cache is
	// not a substitute: another detail can have changed it while this one was in
	// flight.
	var fresh MediaInfo
	found := false
	for _, info := range list {
		if info.DocID == id {
			fresh, found = info, true
			break
		}
	}
	if !found || fresh.FileRef == "" {
		return MediaInfo{}, false
	}
	// It also has to still be this pack's document in the core, and still the
	// document the core holds: a newer answer that replaced it makes this one
	// superseded, and a superseded reference is not something to send with. Both
	// are read under the lock a detail writes under.
	m.stickerMu.Lock()
	owner := m.stickerSet[id]
	cached, held := m.stickers[id]
	m.stickerMu.Unlock()
	if owner != setID || !held || cached.FileRef != fresh.FileRef {
		return MediaInfo{}, false
	}
	return fresh, true
}

// SendSticker sends a sticker the account already owns, by document id. The
// document is the one Telegram holds: nothing is uploaded, so the request is a
// reference to it, and the reference has to be the current one. That is why a
// document this process has not listed is refused with ErrStickerNotLoaded
// instead of being guessed at.
func (m *Manager) SendSticker(ctx context.Context, peerKey string, docID int64, silent bool) (store.Message, error) {
	if docID <= 0 {
		return store.Message{}, errors.New("no sticker was chosen")
	}
	info, ok := m.stickerByID(docID)
	if !ok {
		return store.Message{}, ErrStickerNotLoaded
	}
	client := m.connectedClient()
	if client == nil {
		return store.Message{}, ErrUploadOffline
	}
	ip, err := m.outgoingPeer(peerKey)
	if err != nil {
		return store.Message{}, err
	}
	ref, err := base64.StdEncoding.DecodeString(info.FileRef)
	if err != nil {
		return store.Message{}, err
	}
	media := &tg.InputMediaDocument{
		ID: &tg.InputDocument{ID: info.DocID, AccessHash: info.AccessHash, FileReference: ref},
	}
	randomID := m.beginStandInSend()
	defer m.endStandInSend(randomID)
	res, err := client.API().MessagesSendMedia(ctx, sendMediaRequest(ip, media, "", randomID, silent))
	if err != nil && tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID") {
		// A file reference ages: a session that listed a pack yesterday sends
		// from it today holding a dead one, and the send fails with the raw
		// error. List the pack again once, the way a stale preview is
		// refreshed, and send again only if the reference actually changed -
		// an unchanged one would loop on the same refusal.
		if ctx.Err() == nil {
			if fresh, ok := m.refreshSticker(ctx, docID); ok && fresh.FileRef != info.FileRef {
				if ref, derr := base64.StdEncoding.DecodeString(fresh.FileRef); derr == nil {
					// The refresh is a round trip of its own, and the world can
					// move while it runs: the caller can cancel, and the session
					// can drop or reconnect under a different client. Neither is
					// a state to send from, so both are checked here, immediately
					// before the retry rather than only before the refresh. The
					// retry keeps the peer, the silent flag and the random id of
					// the first attempt, so Telegram still sees one send.
					if ctx.Err() != nil || m.connectedClient() != client {
						return store.Message{}, humanError(err)
					}
					media = &tg.InputMediaDocument{
						ID: &tg.InputDocument{ID: fresh.DocID, AccessHash: fresh.AccessHash, FileReference: ref},
					}
					res, err = client.API().MessagesSendMedia(ctx, sendMediaRequest(ip, media, "", randomID, silent))
				}
			}
		}
	}
	if err != nil {
		return store.Message{}, humanError(err)
	}
	if msg := m.messageForSendReply(res, randomID, peerKey); msg != nil {
		sm := m.cacheMessage(peerKey, msg)
		_ = m.st.TouchDialog(peerKey, msg.ID, int64(msg.Date), 0)
		return sm, nil
	}
	// The send went through and the answer carried no message: the row says a
	// sticker went, and the copy Telegram sends later takes its place.
	stand := `{"sticker_id":` + strconv.FormatInt(docID, 10) + `}`
	if info.Kind == "gif" {
		return m.standInMessage(peerKey, randomID, "", "gif", "", 0), nil
	}
	return m.standInMessage(peerKey, randomID, "", "sticker", stand, 0), nil
}
