package tg

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/downloader"
	dialogquery "github.com/gotd/td/telegram/query/dialogs"
	"github.com/gotd/td/telegram/thumbnail"
	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
	"uno/internal/media"
	"uno/internal/store"
)

// MediaInfo is everything needed to fetch one attachment later.
// ServiceInfo is what a service message's sentence needs beyond its kind: who
// it named, and how the person arrived. Every field is optional, because most
// actions carry none of them and the page falls back to the kind's own words.
type ServiceInfo struct {
	Action  string   `json:"action,omitempty"`
	Via     string   `json:"via,omitempty"`
	Targets []string `json:"targets,omitempty"`
}

type MediaInfo struct {
	Kind       string `json:"kind"`
	PhotoID    int64  `json:"photo_id,omitempty"`
	DocID      int64  `json:"doc_id,omitempty"`
	AccessHash int64  `json:"access_hash,omitempty"`
	FileRef    string `json:"file_ref,omitempty"`
	DC         int    `json:"dc,omitempty"`
	Size       int64  `json:"size,omitempty"`
	Mime       string `json:"mime,omitempty"`
	Name       string `json:"name,omitempty"`
	W          int    `json:"w,omitempty"`
	H          int    `json:"h,omitempty"`
	Duration   int    `json:"duration,omitempty"`
	// Waveform is Telegram's own envelope for a voice note: one byte per slice,
	// each 0..31, about 63 of them. It travels with the message, so a note that
	// arrives draws the shape the sender's client measured rather than a guess
	// this device made. JSON carries it as base64.
	Waveform []byte `json:"waveform,omitempty"`
	// Description is a link preview's own summary line. A card that shows only
	// the site and the title is a headline with no sentence under it.
	Description string `json:"description,omitempty"`
	ThumbType   string `json:"thumb_type,omitempty"`
	PreviewType string `json:"preview_type,omitempty"`
	// MiniThumb is a complete JPEG for the browser, expanded once on ingestion.
	MiniThumb []byte `json:"minithumb,omitempty"`
	// Outline is the path data of Telegram's compact vector thumbnail.
	Outline string `json:"outline,omitempty"`
	// Missing marks a media Telegram named but did not send: an empty photo, an
	// empty document, an empty webpage. The page draws a card that says what it
	// was instead of a blank line, and the log says which shape arrived.
	Missing bool `json:"missing,omitempty"`
	// Poll carries a poll's question, answers, votes and hash. A poll is not
	// drawable from its kind alone, so it travels with the card.
	Poll *PollInfo `json:"poll,omitempty"`
	// Pending marks a preview Telegram is still generating. It is not withheld
	// and must not be drawn as if it were: the page shows a quiet loading state
	// that the real preview replaces.
	Pending bool `json:"pending,omitempty"`
	// Service is the detail behind a service message's kind. A token cannot say
	// "Ali added Bob and 3 others" or "Sara joined by link": those sentences are
	// names, and the names have to come from the action rather than from the
	// row's sender, which is the person who did it and not the people it names.
	Service *ServiceInfo `json:"service,omitempty"`
	// Alt, Free and TextColor are the custom emoji document's own facts: the
	// emoji the entity wraps, whether a non-premium account may send it, and
	// whether it should take the colour of the text around it.
	Alt       string `json:"alt,omitempty"`
	Free      bool   `json:"free,omitempty"`
	TextColor bool   `json:"text_color,omitempty"`
	// URL is a link preview's own address, kept so a preview that carries no
	// site name and no title can still name where it points.
	URL string `json:"url,omitempty"`
	// Emoticon and Value are a dice message's own facts: which game was thrown
	// (die, dart, ball, football, bowling, slot) and the number it landed on.
	// The number is the whole point of the message, so it travels even though
	// the animation itself is not fetched.
	Emoticon string `json:"emoticon,omitempty"`
	Value    int    `json:"value,omitempty"`
	// GroupedID is Telegram's own album id: photos and documents posted together
	// share it. It was never read, so an album of twelve arrived as twelve
	// unrelated messages, each with its own time and its own actions.
	GroupedID int64 `json:"grouped_id,omitempty"`
	// Call facts ride on a service message: which way the call went, why it
	// ended (missed, busy, disconnected) and whether it was a video call. A
	// call's whole point is who called whom and what came of it, so a card that
	// only says "a call happened" says nothing.
	CallDirection string `json:"call_direction,omitempty"`
	CallReason    string `json:"call_reason,omitempty"`
	Video         bool   `json:"video,omitempty"`
	// Payloads for read-only message cards. Older cache rows have only Kind.
	// Poll travels above, with the other media facts.
	Location *LocationInfo `json:"location,omitempty"`
	Venue    *VenueInfo    `json:"venue,omitempty"`
	Contact  *ContactInfo  `json:"contact,omitempty"`
}

// LocationInfo always serializes both coordinates, including on the equator
// and prime meridian. A missing point is a nil *LocationInfo instead.
type LocationInfo struct {
	Lat  float64 `json:"lat"`
	Long float64 `json:"long"`
	// Live marks a shared location that keeps moving for a while.
	Live   bool `json:"live,omitempty"`
	Period int  `json:"period,omitempty"`
}

// VenueInfo describes a place, even if Telegram sent no usable coordinates.
type VenueInfo struct {
	Title   string `json:"title,omitempty"`
	Address string `json:"address,omitempty"`
}

// ContactInfo is a shared contact card.
type ContactInfo struct {
	Name  string `json:"name,omitempty"`
	Phone string `json:"phone,omitempty"`
	User  int64  `json:"user,omitempty"`
}

// PeerKey turns a Telegram peer into the stable cache key used everywhere.
func PeerKey(p tg.PeerClass) (string, bool) {
	switch v := p.(type) {
	case *tg.PeerUser:
		return fmt.Sprintf("user:%d", v.UserID), true
	case *tg.PeerChat:
		return fmt.Sprintf("chat:%d", v.ChatID), true
	case *tg.PeerChannel:
		return fmt.Sprintf("channel:%d", v.ChannelID), true
	}
	return "", false
}

func peerFromUser(u *tg.User) (store.Peer, bool) {
	if u == nil {
		return store.Peer{}, false
	}
	if u.Deleted {
		return store.Peer{Key: fmt.Sprintf("user:%d", u.ID), Kind: store.KindUser, ID: u.ID,
			AccessHash: u.AccessHash, Title: store.DeletedAccountTitle, Deleted: true}, true
	}
	p := store.Peer{
		Key:        fmt.Sprintf("user:%d", u.ID),
		Kind:       store.KindUser,
		ID:         u.ID,
		AccessHash: u.AccessHash,
		Title:      strings.TrimSpace(u.FirstName + " " + u.LastName),
		Username:   u.Username,
		Phone:      u.Phone,
		Bot:        u.Bot,
		Self:       u.Self,
		Verified:   u.Verified,
	}
	if !u.Min {
		p.Contact = &u.Contact
	}
	if p.Title == "" {
		p.Title = u.Username
	}
	if p.Title == "" {
		p.Title = fmt.Sprintf("User %d", u.ID)
	}
	// A regular user can also have no username, phone or photo; missing
	// fields are not evidence that the account was deleted.
	switch ph := u.Photo.(type) {
	case *tg.UserProfilePhoto:
		if ph != nil {
			p.PhotoID, p.PhotoDC, p.PhotoKnown = ph.PhotoID, ph.DCID, true
		}
	case *tg.UserProfilePhotoEmpty:
		// Telegram said this person has no photo. That is a state, not a
		// missing field, and the avatar drawn from the old one must go.
		p.PhotoKnown = true
	}
	return p, true
}

func peerFromChat(c *tg.Chat) store.Peer {
	p := store.Peer{
		Key:     fmt.Sprintf("chat:%d", c.ID),
		Kind:    store.KindChat,
		ID:      c.ID,
		Title:   c.Title,
		Creator: c.Creator,
		Members: c.ParticipantsCount,
	}
	switch ph := c.Photo.(type) {
	case *tg.ChatPhoto:
		if ph != nil {
			p.PhotoID, p.PhotoDC, p.PhotoKnown = ph.PhotoID, ph.DCID, true
		}
	case *tg.ChatPhotoEmpty:
		// A chat that says it has no photo clears the one drawn for it.
		p.PhotoKnown = true
	}
	return p
}

func peerFromChannel(c *tg.Channel) store.Peer {
	p := store.Peer{
		Key:         fmt.Sprintf("channel:%d", c.ID),
		Kind:        store.KindChannel,
		ID:          c.ID,
		AccessHash:  c.AccessHash,
		Title:       c.Title,
		Username:    c.Username,
		Verified:    c.Verified,
		Group:       c.Megagroup,
		Creator:     c.Creator,
		JoinRequest: c.JoinRequest,
		// A forum runs on topics rather than one history, and the page draws a
		// topic list for it. It is a property of the group, not of a message.
		Forum: c.Forum,
		// Whether this account may send here, from the rights this object
		// carries. An object that carries none answers unknown, and unknown
		// keeps the composer. A min object answers unknown; a complete one
		// always answers, so a revoked grant is recorded rather than left
		// standing.
		BroadcastPost: canPostFrom(c, time.Now()),
	}
	// Telegram's min merge contract excludes participant count. A complete
	// channel may omit this optional field; a raw unflagged value is not
	// evidence. The store retains the last positive count when omitted.
	if !c.Min {
		if count, present := c.GetParticipantsCount(); present && count > 0 {
			p.Members = count
		}
	}
	switch ph := c.Photo.(type) {
	case *tg.ChatPhoto:
		if ph != nil {
			p.PhotoID, p.PhotoDC, p.PhotoKnown = ph.PhotoID, ph.DCID, true
		}
	case *tg.ChatPhotoEmpty:
		// A chat that says it has no photo clears the one drawn for it.
		p.PhotoKnown = true
	}
	return p
}

func peerFromForbidden(c *tg.ChannelForbidden) store.Peer {
	canPost := false
	return store.Peer{
		Key:           fmt.Sprintf("channel:%d", c.ID),
		Kind:          store.KindChannel,
		ID:            c.ID,
		AccessHash:    c.AccessHash,
		Title:         c.Title,
		BroadcastPost: &canPost,
	}
}

func (m *Manager) absorbEntities(users []tg.UserClass, chats []tg.ChatClass) {
	skipped := 0
	for _, u := range users {
		if e, ok := u.(*tg.UserEmpty); ok && e != nil {
			if err := m.st.EnsureUserPlaceholder(e.ID); err != nil {
				skipped++
			}
			continue
		}
		v, ok := u.(*tg.User)
		if !ok || v == nil {
			skipped++
			continue
		}
		if err := m.cacheUserEntity(v); err != nil {
			skipped++
		}
	}
	for _, c := range chats {
		var err error
		switch v := c.(type) {
		case *tg.Chat:
			if v == nil {
				skipped++
				continue
			}
			err = m.st.UpsertPeer(peerFromChat(v))
		case *tg.Channel:
			if v == nil {
				skipped++
				continue
			}
			err = m.st.UpsertPeer(peerFromChannel(v))
		case *tg.ChatForbidden:
			if v == nil {
				skipped++
				continue
			}
			err = m.st.UpsertPeer(store.Peer{Key: fmt.Sprintf("chat:%d", v.ID), Kind: store.KindChat, ID: v.ID, Title: v.Title})
		case *tg.ChannelForbidden:
			if v == nil {
				skipped++
				continue
			}
			err = m.st.UpsertPeer(peerFromForbidden(v))
		default:
			skipped++
		}
		if err != nil {
			skipped++
		}
	}
	if skipped > 0 {
		m.mu.Lock()
		m.skippedEntities += skipped
		m.mu.Unlock()
		log.Printf("uno: skipped %d entities that could not be mapped", skipped)
	}
}

func (m *Manager) cacheUserEntity(u *tg.User) error {
	peer, ok := peerFromUser(u)
	if !ok {
		return nil
	}
	if !peer.Deleted {
		return m.st.UpsertPeer(peer)
	}
	changed, err := m.st.MarkUserDeleted(peer)
	if err == nil && changed && m.hub != nil {
		m.hub.Publish(Event{Type: "peer_deleted", Data: map[string]string{"peer_key": peer.Key}})
	}
	return err
}

// updateUser always carries the updated User in its envelope. Do not
// infer deletion from the update ID or fetch additional user information.
func (m *Manager) onUserInfo(_ context.Context, e tg.Entities, update *tg.UpdateUser) error {
	if update == nil {
		return nil
	}
	user := e.Users[update.UserID]
	if user == nil || user.ID != update.UserID || !user.Deleted {
		return nil
	}
	return m.cacheUserEntity(user)
}

func (m *Manager) inputPeer(key string) (tg.InputPeerClass, error) {
	return m.resolveInputPeer(key, false)
}

// Only a confirmed deletion blocks writes. History and forwarding sources
// still need the original access hash, even for a deleted private peer.
func (m *Manager) resolveInputPeer(key string, outgoing bool) (tg.InputPeerClass, error) {
	p, err := m.st.GetPeer(key)
	if err != nil {
		return nil, fmt.Errorf("unknown chat %s", key)
	}
	switch p.Kind {
	case store.KindUser:
		if outgoing && p.Deleted {
			return nil, errors.New("cannot send to a deleted account")
		}
		return &tg.InputPeerUser{UserID: p.ID, AccessHash: p.AccessHash}, nil
	case store.KindChat:
		return &tg.InputPeerChat{ChatID: p.ID}, nil
	case store.KindChannel:
		return &tg.InputPeerChannel{ChannelID: p.ID, AccessHash: p.AccessHash}, nil
	}
	return nil, fmt.Errorf("unsupported peer kind %q", p.Kind)
}

// messagePeer supports Saved Messages even before Telegram lists that dialog.
// The shortcut must refer to this manager's signed-in account, never a stored
// account from a different profile.
func (m *Manager) messagePeer(key string) (tg.InputPeerClass, error) {
	return m.resolveMessagePeer(key, false)
}

func (m *Manager) outgoingPeer(key string) (tg.InputPeerClass, error) {
	return m.resolveMessagePeer(key, true)
}

func (m *Manager) resolveMessagePeer(key string, outgoing bool) (tg.InputPeerClass, error) {
	m.mu.Lock()
	self := m.self
	m.mu.Unlock()
	if self != nil && self.ID > 0 && key == fmt.Sprintf("user:%d", self.ID) {
		return &tg.InputPeerSelf{}, nil
	}
	return m.resolveInputPeer(key, outgoing)
}

// reactionsToJSON turns Telegram's reaction counts into the shape the interface
// renders: one entry per emoji with its count and whether this account chose it.
func reactionsToJSON(rs tg.MessageReactions) string {
	if len(rs.Results) == 0 {
		return ""
	}
	type row struct {
		Emoji string `json:"emoji,omitempty"`
		// A document id is 64-bit and a page number is not, so it travels as a
		// string: rounded to a float, 5361600000000000000 comes back wrong and
		// the pill would react with a different document.
		DocID string `json:"doc_id,omitempty"`
		// Kind names a reaction that has no emoji of its own, such as a paid
		// star, so the interface can draw it instead of dropping the row.
		Kind   string `json:"kind,omitempty"`
		Count  int    `json:"count"`
		Chosen bool   `json:"chosen"`
	}
	out := make([]row, 0, len(rs.Results))
	for _, r := range rs.Results {
		var one row
		switch v := r.Reaction.(type) {
		case *tg.ReactionEmoji:
			one.Emoji = v.Emoticon
		case *tg.ReactionPaid:
			// A paid star reaction carries a count and no emoji of its own. It
			// used to be dropped entirely, which hid the count too.
			one.Kind = "paid"
		case *tg.ReactionCustomEmoji:
			// A custom reaction is a document, not an emoji. Flattening it to a
			// word made the pill read "star" and sent an ordinary star back.
			one.DocID = strconv.FormatInt(v.DocumentID, 10)
		}
		// A paid star has neither an emoji nor a document, so the guard has to
		// admit a row that only names its kind.
		if (one.Emoji == "" && one.DocID == "" && one.Kind == "") || r.Count == 0 {
			continue
		}
		one.Count = r.Count
		one.Chosen = r.ChosenOrder != 0
		out = append(out, one)
	}
	if len(out) == 0 {
		return ""
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return ""
	}
	return string(raw)
}

// ErrPremiumOnly is returned when the account is not Telegram Premium and the
// action needs it. The page says so in words; this is the server-side backstop.
var ErrPremiumOnly = errors.New("Custom emoji reactions need Telegram Premium.")

// SendReaction adds this account's reaction to a message, or removes it when
// both emoji and docID are empty. A custom reaction is a document id, not an
// emoji, and only a premium account may add one: the flag is read here at call
// time, because a subscription lapses and a value cached at login would be
// wrong in exactly the case that matters. Removal needs no premium, so a lapsed
// account can always take its own custom reaction off.
func (m *Manager) SendReaction(ctx context.Context, peerKey string, msgID int, emoji string, docID int64) error {
	// Same as typing: a cached peer answers without a connection, and the next
	// line used to be a nil client.
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	peer, err := m.resolveInputPeer(peerKey, true)
	if err != nil {
		return err
	}
	reaction := []tg.ReactionClass{}
	switch {
	case docID != 0:
		if !m.isPremium() {
			return ErrPremiumOnly
		}
		reaction = append(reaction, &tg.ReactionCustomEmoji{DocumentID: docID})
	case emoji != "":
		reaction = append(reaction, &tg.ReactionEmoji{Emoticon: emoji})
	}
	if _, err := m.client.API().MessagesSendReaction(ctx, &tg.MessagesSendReactionRequest{
		Peer:     peer,
		MsgID:    msgID,
		Reaction: reaction,
	}); err != nil {
		return humanError(err)
	}
	return nil
}

// isPremium reports the account's own premium flag as of now.
func (m *Manager) isPremium() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.self != nil && m.self.Premium
}

// SyncDialogs pulls the chat list and caches it. Failures are recorded, not
// swallowed: an empty chat list that hides its own cause is the worst outcome.
func (m *Manager) SyncDialogs(ctx context.Context) error {
	return m.refreshDialogs(ctx, true)
}

// The gap worker reports one outcome after all pending passes. It still
// records dialog refresh status, but must not publish every pass's error.
func (m *Manager) refreshDialogs(ctx context.Context, reportFailure bool) error {
	if err := ctx.Err(); err != nil && !reportFailure {
		return err
	}
	m.requestFolderRefresh()
	err := m.syncDialogs(ctx)
	if ctxErr := ctx.Err(); ctxErr != nil && !reportFailure {
		return ctxErr // No status update from a retired fallback.
	}
	// A refresh that found the walk already running is not a failure of the chat
	// list: the running walk publishes what it finds. Recording it as one put a
	// "could not load your chats" line in front of a reader whose chats were
	// there all along.
	busy := errors.Is(err, ErrDialogSyncBusy)
	m.mu.Lock()
	m.lastSyncAt = time.Now().Unix()
	if err != nil && !busy {
		m.lastSyncErr = err.Error()
	} else if err == nil {
		m.lastSyncErr = ""
	}
	m.mu.Unlock()
	if err != nil && !busy && reportFailure {
		m.hub.Publish(Event{Type: "notice", Data: map[string]string{
			"text": "Could not load your chats: " + err.Error(),
		}})
	}
	return err
}

func (m *Manager) syncDialogs(ctx context.Context) error {
	client := m.connectedClient()
	if client == nil {
		return errors.New("not connected to Telegram")
	}
	return m.syncDialogFolders(ctx, client.API())
}

// ErrDialogSyncBusy is what a refresh returns when the walk already running has
// not finished in time. It is not a failure of the chat list: the running walk
// publishes what it finds, so the caller keeps the list it has and asks again.
var ErrDialogSyncBusy = errors.New("the chat list is already being refreshed")

// beginDialogSync takes the one walk slot, or refuses at once.
//
// A caller that cannot have the slot must not wait for it. The request it serves
// holds one of the eight IPC slots for the whole wait, so eight refreshes queued
// behind one walk were the entire pool and every other request - including one
// that needed nothing from Telegram - was answered "busy". A redundant refresh
// is a request whose answer the reader already has on screen, so the honest
// answer is the cached list and "refreshing", not a place in a queue behind a
// walk that may run for a minute on a large account.
func (m *Manager) beginDialogSync(ctx context.Context) (func(), error) {
	m.dialogSyncOnce.Do(func() { m.dialogSyncSlot = make(chan struct{}, 1) })
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case m.dialogSyncSlot <- struct{}{}:
		return func() { <-m.dialogSyncSlot }, nil
	default:
		return nil, ErrDialogSyncBusy
	}
}

type dialogFolderRPC interface {
	MessagesGetDialogs(context.Context, *tg.MessagesGetDialogsRequest) (tg.MessagesDialogsClass, error)
}

// Keep a separate cursor for the archive. A folder summary on the main
// page is not a dialog, and its top peer is not an archive page.
//
// One walk at a time. Every path that refreshes the chat list comes through
// here - the dialogs request in internal/server/server.go, the manager's
// startup and reconnect paths, chat invites, folder links and channel joins -
// and two walks interleaving would leave the main folder's cursor and the
// archive's cursor from different passes, which is a state neither walk can
// produce on its own. A mutex rather than a single-flight: each caller keeps
// its own context, so a caller that cancels cancels only its own walk instead
// of the shared one, and the worst case is a redundant walk rather than a
// chat list that empties because someone navigated away mid-sync.
func (m *Manager) syncDialogFolders(ctx context.Context, api dialogFolderRPC) error {
	release, err := m.beginDialogSync(ctx)
	if err != nil {
		return err
	}
	defer release()
	folder := func(id int) dialogquery.QueryFunc {
		return func(ctx context.Context, req dialogquery.Request) (tg.MessagesDialogsClass, error) {
			r := &tg.MessagesGetDialogsRequest{
				OffsetDate: req.OffsetDate, OffsetID: req.OffsetID, OffsetPeer: req.OffsetPeer,
				Limit: req.Limit, ExcludePinned: req.OffsetID != 0,
			}
			r.SetFolderID(id) // Zero must be present on the wire for the main list.
			page, err := api.MessagesGetDialogs(ctx, r)
			if err != nil || id == 0 {
				return page, err
			}
			// Some archive pages omit the optional folder on individual rows.
			for _, item := range pageDialogs(page) {
				if d, ok := item.(*tg.Dialog); ok {
					if _, explicit := d.GetFolderID(); !explicit {
						d.SetFolderID(id)
					}
				}
			}
			return page, nil
		}
	}
	return m.syncDialogPages(ctx, folder(0), folder(1))
}

func pageDialogs(page tg.MessagesDialogsClass) []tg.DialogClass {
	if data, ok := page.(interface{ GetDialogs() []tg.DialogClass }); ok {
		return data.GetDialogs()
	}
	return nil
}

// dialogPace is the gap between chat-list pages, the same idea as scanPace.
const dialogPace = 150 * time.Millisecond

func (m *Manager) syncDialogPages(ctx context.Context, queries ...dialogquery.Query) error {
	var query dialogquery.Query
	pages, visiblePages := 0, 0
	publish := func() { m.hub.Publish(Event{Type: "dialogs", Data: nil}) }
	defer func() {
		// Keep the first page usable before the remaining requests finish.
		// If a later request fails, the already-cached pages still belong on screen.
		if visiblePages > 1 {
			publish()
		}
	}()
	cachePage := dialogquery.QueryFunc(func(ctx context.Context, req dialogquery.Request) (tg.MessagesDialogsClass, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// Pages go out one at a time, after the shared flood gate and with a gap
		// between them. A throttle is a pause on that gate and the same page is
		// asked for again, so a big account costs a wait, not a partial list.
		var res tg.MessagesDialogsClass
		var refill uint64
		var dialogSnapshot store.DialogSnapshotToken
		for {
			if !m.gate.Wait(func() bool { return ctx.Err() != nil }) {
				return nil, ctx.Err()
			}
			if pages > 0 {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(dialogPace):
				}
			}
			var err error
			refill = m.st.CollectRefillEpoch()
			dialogSnapshot = m.st.BeginDialogSnapshot()
			res, err = query.Query(ctx, req)
			if err == nil {
				break
			}
			m.st.EndDialogSnapshot(dialogSnapshot)
			if wait, isFlood := tgerr.AsFloodWait(err); isFlood {
				m.gate.Note(wait, "dialogs flood wait")
				until, _ := m.gate.Until()
				_ = m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
				continue
			}
			diag.LogError(fmt.Sprintf("uno: getDialogs page %d failed", pages+1), err)
			return nil, err
		}
		defer m.st.EndDialogSnapshot(dialogSnapshot)
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		applied, err := m.st.ApplyRefillIfCurrent(refill, func(write func(store.Message) error) error {
			return m.cacheDialogsPageWithDialogWriter(res, write, func(d store.Dialog) error {
				return m.st.UpsertDialogSnapshot(dialogSnapshot, d)
			})
		})
		if err != nil {
			return nil, err
		}
		if !applied {
			// Do not report an incomplete dialog refresh as a fully
			// successful, empty final page.
			return nil, ErrHistoryRefillStale
		}
		pages++
		// An empty archive must not trigger a second full list read.
		for _, item := range pageDialogs(res) {
			if _, ok := item.(*tg.Dialog); ok {
				visiblePages++
				if visiblePages == 1 {
					publish()
				}
				break
			}
		}
		return res, nil
	})
	for _, query = range queries {
		iter := dialogquery.NewIterator(cachePage, 100)
		for iter.Next(ctx) {
			// The query wrapper caches the raw page, including empty peers.
		}
		if err := iter.Err(); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) cacheDialogsPage(res tg.MessagesDialogsClass) error {
	return m.cacheDialogsPageUsing(res, m.st.UpsertMessage)
}

func (m *Manager) cacheDialogsPageUsing(res tg.MessagesDialogsClass, write func(store.Message) error) error {
	return m.cacheDialogsPageWithDialogWriter(res, write, m.st.UpsertDialog)
}

// Use the same read cursors and folder, mute and pin state for a full
// list snapshot and a targeted refresh of a newly joined channel.
func dialogFromTelegram(key string, d *tg.Dialog, order int64) store.Dialog {
	return store.Dialog{
		PeerKey:        key,
		Pinned:         d.Pinned,
		Unread:         d.UnreadCount,
		UnreadMark:     d.UnreadMark,
		UnreadMentions: d.UnreadMentionsCount,
		MuteUntil:      muteUntil(d.NotifySettings),
		TopMessage:     d.TopMessage,
		ReadOutbox:     d.ReadOutboxMaxID,
		ReadInbox:      d.ReadInboxMaxID,
		Folder:         d.FolderID,
		OrderTS:        order,
	}
}

func (m *Manager) cacheDialogsPageWithDialogWriter(res tg.MessagesDialogsClass, write func(store.Message) error, upsertDialog func(store.Dialog) error) error {
	var dialogs []tg.DialogClass
	var messages []tg.MessageClass
	var chats []tg.ChatClass
	var users []tg.UserClass
	switch v := res.(type) {
	case *tg.MessagesDialogs:
		dialogs, messages, chats, users = v.Dialogs, v.Messages, v.Chats, v.Users
	case *tg.MessagesDialogsSlice:
		dialogs, messages, chats, users = v.Dialogs, v.Messages, v.Chats, v.Users
	case *tg.MessagesDialogsNotModified:
		return nil
	}
	log.Printf("uno: getDialogs returned %d dialogs, %d messages, %d chats, %d users", len(dialogs), len(messages), len(chats), len(users))
	m.absorbEntities(users, chats)

	type dialogPreview struct {
		id, date int
		message  *tg.Message
		call     *tg.MessageService
	}
	latest := map[string]dialogPreview{}
	for _, mc := range messages {
		var peer tg.PeerClass
		var preview dialogPreview
		switch msg := mc.(type) {
		case *tg.Message:
			if msg == nil {
				continue
			}
			peer = msg.PeerID
			preview = dialogPreview{id: msg.ID, date: msg.Date, message: msg}
		case *tg.MessageService:
			if msg == nil {
				continue
			}
			// The service entry can be present even though it cannot be shown.
			// Apply the suppression, but let an older ordinary row be the preview.
			if msg.TTLPeriod > 0 {
				if key, ok := PeerKey(msg.PeerID); ok && msg.ID > 0 {
					if err := m.cacheServiceUsing(key, msg, write); err != nil {
						return err
					}
				}
				continue
			}
			if call, ok := msg.Action.(*tg.MessageActionPhoneCall); !ok || call == nil {
				continue
			}
			peer = msg.PeerID
			preview = dialogPreview{id: msg.ID, date: msg.Date, call: msg}
		default:
			continue
		}
		key, ok := PeerKey(peer)
		if !ok {
			continue
		}
		if cur, exists := latest[key]; !exists || preview.id > cur.id {
			latest[key] = preview
		}
	}
	for _, dc := range dialogs {
		d, ok := dc.(*tg.Dialog)
		if !ok {
			continue
		}
		key, ok := PeerKey(d.Peer)
		if !ok {
			continue
		}
		var order int64
		if lm, ok := latest[key]; ok {
			order = int64(lm.date)
		}
		if err := upsertDialog(dialogFromTelegram(key, d, order)); err != nil {
			return err
		}
	}
	for key, preview := range latest {
		var row store.Message
		if preview.call != nil {
			row = serviceForCache(key, preview.call)
		} else {
			row = m.messageForCache(key, preview.message)
		}
		if err := write(row); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) cacheMessage(peerKey string, msg *tg.Message) store.Message {
	sm := m.messageForCache(peerKey, msg)
	_ = m.st.UpsertMessage(sm)
	return m.withForwardTitle(sm)
}

// A live event does not go through the history query that resolves a forwarded
// message's origin, so the title is read here from local storage. Only an
// explicit original peer is looked up: a name-only attribution is text.
func (m *Manager) withForwardTitle(sm store.Message) store.Message {
	if sm.ForwardKey != "" {
		if peer, err := m.st.GetPeer(sm.ForwardKey); err == nil {
			sm.ForwardName = peer.Title
		}
	}
	return sm
}

func (m *Manager) messageForCache(peerKey string, msg *tg.Message) store.Message {
	sm := store.Message{
		PeerKey: peerKey,
		MsgID:   msg.ID,
		TS:      int64(msg.Date),
		Text:    msg.Message,
		Out:     msg.Out,
		// Telegram's own answer for this message: protected or allowed. A chat
		// can also be protected as a whole, but that is a property of the chat
		// rather than of the message, so it is not written here - the policy that
		// answers for an action reads both.
		Noforwards: protectionFromTelegram(msg.Noforwards),
	}
	if sk, ok := PeerKey(msg.FromID); ok {
		sm.SenderKey = sk
	}
	// The original source, not the sharer. SavedFrom* can name an intermediate
	// chat and a signed post names its author, so neither is the origin; an
	// imported or PSA post has no source a person can point at.
	if f, ok := msg.GetFwdFrom(); ok && !f.Imported && f.PsaType == "" {
		sm.Forwarded = true
		if name := strings.TrimSpace(f.FromName); name != "" {
			sm.ForwardName = name
		} else {
			sm.ForwardKey, _ = PeerKey(f.FromID)
		}
	}
	if msg.EditDate != 0 {
		sm.EditTS = int64(msg.EditDate)
		hide := msg.EditHide
		sm.EditHide = &hide
	}
	// Channel posts carry a view counter and, when comments exist, the number
	// of replies in the linked discussion. Private and group messages have no
	// view counter and Telegram omits the fields, so they stay 0.
	if v, ok := msg.GetViews(); ok && v > 0 {
		sm.Views = v
	}
	if r, ok := msg.GetReplies(); ok && r.Replies > 0 {
		sm.Replies = r.Replies
		// The same counter means comments on a channel post and replies in a
		// forum topic. Comments is what tells them apart: it is set only when
		// the chat is a broadcast channel with a linked discussion, which is
		// the only case where the number opens a discussion group.
		sm.Comments = r.Comments
	}
	if rh, ok := msg.ReplyTo.(*tg.MessageReplyHeader); ok {
		sm.ReplyTo = rh.ReplyToMsgID
		// The raw thread root, kept as Telegram sent it. It is not proof of a
		// forum topic: reply_to_top_id is the root of any thread, an ordinary
		// comment thread has one too, it is optional, and messageReplyHeader
		// marks a forum topic with its own forum_topic flag, which this does not
		// read. Nothing selects a topic from this field.
		sm.ReplyToTop = rh.ReplyToTopID
		// The one thing that says this message is in a forum topic is the
		// header's own flag, so it is recorded as the tri-state it is: yes and
		// no are what Telegram said, and a copy that carries no header leaves
		// the row unknown rather than calling an ordinary thread a non-topic.
		//
		// The header can also name the peer its thread lives in - the discussion
		// group of a channel post, for one - and the root it names is a bare
		// number. A thread rooted in another chat is not this chat's topic, so the
		// row is written with the same peer-qualified decision the readers apply;
		// a row stored without it would be shown by every path that trusts the
		// stored marker, which is the disagreement this closes.
		foreign := false
		if rh.ReplyToPeerID != nil {
			if key, ok := PeerKey(rh.ReplyToPeerID); !ok || key != peerKey {
				foreign = true
			}
		}
		if rh.ForumTopic && !foreign {
			sm.ForumTopic = store.ForumTopicYes
			// The root travels with the marker: both are what this one header
			// said, and a marker paired with a root from another copy would name
			// a topic nobody observed.
			sm.ForumTopicRoot = rh.ReplyToTopID
		} else {
			sm.ForumTopic = store.ForumTopicNo
		}
	}
	sm.Entities = entitiesToJSON(msg.Entities)
	// The self-destruct timer travels with the media. It is recorded so a later
	// delete can tell a recall from a timer running out: a timed message is
	// never kept (see Store.MarkDeleted).
	sm.TTL = ttlOf(msg.Media)
	// A message-level auto-delete timer is independent of media TTL. Learn
	// only the retention restriction here; do not change rendering or storage
	// duration for an otherwise ordinary message.
	if msg.TTLPeriod > 0 && msg.ID > 0 {
		actualPeer, ok := PeerKey(msg.PeerID)
		sm.AutoDelete = ok && actualPeer == peerKey
	}
	if sm.TTL == 0 {
		sm.InlineButtons = m.messageInlineMarkup(peerKey, msg)
	}
	sm.Reactions = reactionsToJSON(msg.Reactions)
	kind, info := mediaFromTG(msg.Media)
	// The album id sits beside the media on a message, not inside it, so this
	// is the one place that can see it.
	info.GroupedID = msg.GroupedID
	sm.MediaKind = kind
	if kind != "" {
		if b, err := json.Marshal(info); err == nil {
			sm.MediaJSON = string(b)
			sm.StampPhotoRevision()
		}
	}
	// A link or a button that goes missing on a real account has to be traceable
	// to the update that carried it. Every ingest path builds its row here, so
	// this is the one place that sees the message as Telegram sent it. Only a
	// message that carried markup says anything, so a busy account stays quiet
	// and a plain text message logs nothing.
	if n := len(msg.Entities); diag.Enabled(diag.LevelDebug) && (n > 0 || msg.ReplyMarkup != nil) {
		log.Printf("uno: message %d in %s: media=%q entities=%d%s buttons=%d",
			msg.ID, peerKey, kind, n, entityTypesOf(msg.Entities), inlineButtonCount(sm.InlineButtons))
	}
	if kind == "" && strings.TrimSpace(sm.Text) == "" {
		// Nothing to draw: say which shape arrived, because a screenshot of a
		// blank line cannot.
		log.Printf("uno: message %d in %s: nothing to render: media=%T", msg.ID, peerKey, msg.Media)
	}
	if msg.ReplyMarkup != nil && sm.InlineButtons == "" {
		if sm.TTL != 0 {
			log.Printf("uno: message %d in %s: a %T reply markup was not kept: the message is timed", msg.ID, peerKey, msg.ReplyMarkup)
		} else {
			log.Printf("uno: message %d in %s: a %T reply markup produced no buttons", msg.ID, peerKey, msg.ReplyMarkup)
		}
	}
	return sm
}

// entityTypesOf names the entity types a message carried, so the log line can
// say what arrived without printing the message itself.
func entityTypesOf(list []tg.MessageEntityClass) string {
	if len(list) == 0 {
		return ""
	}
	names := make([]string, 0, len(list))
	for _, e := range list {
		names = append(names, strings.TrimPrefix(fmt.Sprintf("%T", e), "*tg.MessageEntity"))
	}
	return " (" + strings.Join(names, ",") + ")"
}

// serviceName names the service messages worth drawing, in the reader's terms.
// A person who was sent a gift should see that a gift was sent even when Uno
// cannot draw the gift itself.
func serviceName(a tg.MessageActionClass) string {
	switch a.(type) {
	case *tg.MessageActionGiftPremium, *tg.MessageActionGiftStars,
		*tg.MessageActionGiftTon, *tg.MessageActionStarGift, *tg.MessageActionStarGiftUnique:
		return "gift"
	case *tg.MessageActionGiftCode:
		return "giftcode"
	case *tg.MessageActionGiveawayLaunch:
		return "giveaway"
	case *tg.MessageActionGiveawayResults:
		return "giveawayresults"
	case *tg.MessageActionPrizeStars:
		return "prize"
	case *tg.MessageActionPinMessage:
		return "pinned"
	case *tg.MessageActionChatAddUser, *tg.MessageActionChatJoinedByLink,
		*tg.MessageActionChatJoinedByRequest:
		return "joined"
	case *tg.MessageActionChatDeleteUser:
		return "left"
	case *tg.MessageActionPhoneCall:
		// A discard reason is enough to know a call is over, even when
		// Telegram has no duration to report.
		if v, ok := a.(*tg.MessageActionPhoneCall); ok && (v.Duration > 0 || v.Reason != nil) {
			return "callended"
		}
		return "callstarted"
	case *tg.MessageActionGroupCall, *tg.MessageActionGroupCallScheduled:
		return "videocall"
	case *tg.MessageActionChatEditTitle:
		return "titlechanged"
	case *tg.MessageActionChatEditPhoto, *tg.MessageActionChatDeletePhoto:
		return "photochanged"
	case *tg.MessageActionSetMessagesTTL:
		return "ttlchanged"
	case *tg.MessageActionScreenshotTaken:
		return "screenshot"
	case *tg.MessageActionGameScore:
		return "gamescore"
	case *tg.MessageActionChatCreate, *tg.MessageActionChannelCreate:
		return "created"
	case *tg.MessageActionContactSignUp:
		return "signedup"
	case *tg.MessageActionHistoryClear:
		return "historycleared"
	case *tg.MessageActionPaymentSent, *tg.MessageActionPaymentSentMe:
		return "payment"
	case *tg.MessageActionGeoProximityReached:
		return "proximity"
	case *tg.MessageActionBotAllowed:
		return "botallowed"
	case *tg.MessageActionTopicCreate, *tg.MessageActionTopicEdit:
		return "topic"
	}
	return "other"
}

// serviceForCache builds the row for a service message: a kind and a short name
// and no text, so the page draws a card and the search index stays free of it.
// A call carries its own facts in the action: which way it went, whether it
// was picked up, why it ended and whether it was a video call. Flattening all
// of that into "a call started here" throws away the only thing the message
// has to say.
// serviceInfo names the people an action names, so the page can write a
// sentence instead of drawing a token. It answers nil when the action has no
// names of its own, which is most of them: the caller then keeps the token.
func serviceInfo(a tg.MessageActionClass) *ServiceInfo {
	switch v := a.(type) {
	case *tg.MessageActionChatAddUser:
		if v == nil || len(v.Users) == 0 {
			return nil
		}
		out := &ServiceInfo{Action: "added"}
		for _, id := range v.Users {
			if key, ok := PeerKey(&tg.PeerUser{UserID: id}); ok {
				out.Targets = append(out.Targets, key)
			}
		}
		if len(out.Targets) == 0 {
			return nil
		}
		return out
	case *tg.MessageActionChatJoinedByLink:
		return &ServiceInfo{Action: "joined", Via: "link"}
	case *tg.MessageActionChatJoinedByRequest:
		return &ServiceInfo{Action: "joined", Via: "request"}
	case *tg.MessageActionChatDeleteUser:
		if v == nil {
			return nil
		}
		key, ok := PeerKey(&tg.PeerUser{UserID: v.UserID})
		if !ok {
			return nil
		}
		return &ServiceInfo{Action: "removed", Targets: []string{key}}
	case *tg.MessageActionPinMessage:
		// The action names the message it pinned only through the row's reply
		// header, which the page already has; what it cannot work out on its own
		// is who did it, and that is the row's sender.
		return &ServiceInfo{Action: "pinned"}
	}
	return nil
}

func serviceForCache(peerKey string, msg *tg.MessageService) store.Message {
	sm := store.Message{
		PeerKey: peerKey,
		MsgID:   msg.ID,
		TS:      int64(msg.Date),
		Out:     msg.Out,
	}
	sm.MediaKind = "service"
	if actualPeer, ok := PeerKey(msg.PeerID); ok && actualPeer == peerKey && msg.ID > 0 && msg.TTLPeriod > 0 {
		sm.AutoDelete = true
		return sm // The store only needs the key, never the expiring payload.
	}
	if sk, ok := PeerKey(msg.FromID); ok {
		sm.SenderKey = sk
	}
	name := serviceName(msg.Action)
	info := MediaInfo{Kind: "service", Name: name}
	if detail := serviceInfo(msg.Action); detail != nil {
		info.Service = detail
	}
	if call, ok := msg.Action.(*tg.MessageActionPhoneCall); ok {
		info.CallDirection = callDirection(msg.Out)
		info.CallReason = callReason(call)
		info.Video = call.Video
		if call.Duration > 0 {
			info.Duration = call.Duration
		}
	}
	if b, err := json.Marshal(info); err == nil {
		sm.MediaJSON = string(b)
	}
	if diag.Enabled(diag.LevelDebug) {
		log.Printf("uno: service message %d in %s: action=%T", msg.ID, peerKey, msg.Action)
	}
	return sm
}

func (m *Manager) publishHiddenService(row store.Message) {
	m.hub.Publish(Event{Type: "delete", Data: map[string]any{
		"peer_key": row.PeerKey, "ids": []int{row.MsgID}, "service_only": true,
	}})
}

// cacheServiceUsing writes through the caller's refill guard. Remove a timed
// service from open views as well as the cache, even if a previous read had
// already delivered a copy without the optional timer.
func (m *Manager) cacheServiceUsing(peerKey string, svc *tg.MessageService, write func(store.Message) error) error {
	row := serviceForCache(peerKey, svc)
	if err := write(row); err != nil {
		return err
	}
	if row.AutoDelete {
		m.publishHiddenService(row)
	}
	return nil
}

// callDirection names which way a call went. The flag lives on the service
// message, not the action, and TDLib's own filter for missed calls matches
// incoming call messages - so Out on the message is the direction, with no
// inversion to invent.
func callDirection(out bool) string {
	if out {
		return "out"
	}
	return "in"
}

// callReason names Telegram's discard reason separately from duration and
// direction. A normal hangup does not identify who ended the call; duration
// is optional and a zero-length call may still have been connected.
func callReason(call *tg.MessageActionPhoneCall) string {
	switch call.Reason.(type) {
	case *tg.PhoneCallDiscardReasonMissed:
		return "missed"
	case *tg.PhoneCallDiscardReasonBusy:
		return "busy"
	case *tg.PhoneCallDiscardReasonDisconnect:
		return "disconnected"
	case *tg.PhoneCallDiscardReasonHangup:
		return "ended"
	case *tg.PhoneCallDiscardReasonMigrateConferenceCall:
		// Telegram moved the call into a group call. It did not end the way
		// any of the other reasons say, so it keeps its own word.
		return "migrated"
	}
	return ""
}

// unpackServices keeps the service messages a page carries. They used to be
// dropped before anything could draw them, so a gift or a giveaway simply was
// not there.
func unpackServices(res tg.MessagesMessagesClass) []*tg.MessageService {
	var raw []tg.MessageClass
	switch v := res.(type) {
	case *tg.MessagesMessages:
		raw = v.Messages
	case *tg.MessagesMessagesSlice:
		raw = v.Messages
	case *tg.MessagesChannelMessages:
		raw = v.Messages
	}
	out := make([]*tg.MessageService, 0)
	for _, mc := range raw {
		if svc, ok := mc.(*tg.MessageService); ok && svc != nil {
			out = append(out, svc)
		}
	}
	return out
}

// Telegram distinguishes a real point at (0, 0) from GeoPointEmpty.
func locationFromTG(geo tg.GeoPointClass, live bool, period int) *LocationInfo {
	g, ok := geo.(*tg.GeoPoint)
	if !ok || g == nil || !(g.Lat >= -90 && g.Lat <= 90 && g.Long >= -180 && g.Long <= 180) {
		return nil
	}
	return &LocationInfo{Lat: g.Lat, Long: g.Long, Live: live, Period: period}
}

// mediaFromTG flattens Telegram's media tree into a kind plus fetch info.
func mediaFromTG(media tg.MessageMediaClass) (string, MediaInfo) {
	// A typed-nil media is a real case in Telegram's own replies and used to
	// take the core down.
	if media == nil {
		return "", MediaInfo{}
	}
	defer func() {
		if r := recover(); r != nil {
			log.Printf("uno: media classification recovered: %v", r)
		}
	}()
	switch v := media.(type) {
	case nil:
		return "", MediaInfo{}

	case *tg.MessageMediaPhoto:
		// A photo that is missing, or present as a typed nil, is a real shape
		// in Telegram's replies and used to take the core down.
		if v == nil || v.Photo == nil {
			return "photo", MediaInfo{Kind: "photo", Missing: true}
		}
		ph, ok := v.Photo.AsNotEmpty()
		if !ok || ph == nil {
			return "photo", MediaInfo{Kind: "photo", Missing: true}
		}
		info := MediaInfo{
			Kind:       "photo",
			PhotoID:    ph.ID,
			AccessHash: ph.AccessHash,
			FileRef:    base64.StdEncoding.EncodeToString(ph.FileReference),
			DC:         ph.DCID,
		}
		// The photograph itself: the largest size, which is what the viewer
		// opens. Everything below picks a preview smaller than it, and falls
		// back to it only when the photograph has no other size at all.
		fullW, fullH, fullKind, fullBytes := 0, 0, "", int64(0)
		for _, size := range ph.Sizes {
			kind, w, h, bytes := downloadedPhotoSize(size)
			if kind == "" {
				continue
			}
			if w*h > fullW*fullH {
				fullW, fullH, fullKind, fullBytes = w, h, kind, bytes
			}
		}
		info.W, info.H, info.ThumbType, info.Size = fullW, fullH, fullKind, fullBytes
		fullArea := fullW * fullH
		previewArea := 0
		// The smallest size that still covers a row, for the photos Telegram
		// returns with nothing inside a 320 box: without it, fileLocation fell
		// back to the largest size and a row decoded the full photograph.
		coverKind, coverArea := "", 0
		// And the largest size that is smaller than the photograph, for the
		// portraits that fit neither rule: a tall size has a height past the 320
		// box and a width under the row, so both tests above skip it and the row
		// pulled the whole picture. A tall size is exactly what a tall row wants.
		underKind, underArea := "", 0
		for _, size := range ph.Sizes {
			info.embeddedPreview(size)
			kind, w, h, _ := downloadedPhotoSize(size)
			if kind == "" {
				continue
			}
			// Prefer the largest preview bounded by 320px, which is cheap and
			// sharp enough at a row's width. A photograph that is itself inside
			// that box is the cheap preview, so this test sees it too.
			if w <= 320 && h <= 320 && w*h > previewArea {
				info.PreviewType, previewArea = kind, w*h
			}
			// The covering fallbacks are for a row's worth of picture, and the
			// photograph is not its own cover.
			if w*h >= fullArea {
				continue
			}
			if w >= rowPreviewWidth && (coverKind == "" || w*h < coverArea) {
				coverKind, coverArea = kind, w*h
			}
			if w*h > underArea {
				underKind, underArea = kind, w*h
			}
		}
		if info.PreviewType == "" {
			info.PreviewType = coverKind
		}
		if info.PreviewType == "" {
			info.PreviewType = underKind
		}
		if info.PreviewType == "" {
			// One size only, and it is the photograph. The row shows it, because
			// there is nothing cheaper to show.
			info.PreviewType = fullKind
		}
		// A photo is counted, not logged: a line per photo is two hundred lines
		// in a channel with two hundred photographs, and this runs all day in
		// someone's window. The counters answer the question the line was added
		// for - how many photos arrive with no size inside a 320 box - and a
		// normal session prints nothing at all.
		previewW, previewH, previewBytes := photoPreviewSize(ph.Sizes, info.PreviewType)
		if line, due := photoSizes.observe(info.W, info.H, previewW, previewH, previewBytes, info.PreviewType != ""); due {
			log.Print(line)
		}
		return "photo", info

	case *tg.MessageMediaDocument:
		if v == nil || v.Document == nil {
			return "file", MediaInfo{Kind: "file", Missing: true}
		}
		doc, ok := v.Document.AsNotEmpty()
		if !ok || doc == nil {
			return "file", MediaInfo{Kind: "file", Missing: true}
		}
		info := MediaInfo{
			Kind:       "file",
			DocID:      doc.ID,
			AccessHash: doc.AccessHash,
			FileRef:    base64.StdEncoding.EncodeToString(doc.FileReference),
			DC:         doc.DCID,
			Size:       doc.Size,
			Mime:       doc.MimeType,
		}
		for _, t := range doc.Thumbs {
			info.embeddedPreview(t)
			if kind, _, _, _ := downloadedPhotoSize(t); info.ThumbType == "" && kind != "" {
				info.ThumbType = kind
			}
		}
		kind := "file"
		// The attribute names and the mime are logged for every media message:
		// "it showed up as a file card" has to be answerable from the log.
		var attrs []string
		hasImageSize := false
		for _, a := range doc.Attributes {
			switch at := a.(type) {
			case *tg.DocumentAttributeImageSize:
				attrs = append(attrs, "ImageSize")
				info.W, info.H = at.W, at.H
				hasImageSize = true
			case *tg.DocumentAttributeFilename:
				attrs = append(attrs, "Filename")
				info.Name = at.FileName
			case *tg.DocumentAttributeVideo:
				attrs = append(attrs, "Video")
				info.W, info.H = at.W, at.H
				info.Duration = int(at.Duration)
				if at.RoundMessage {
					kind = "round"
				} else {
					kind = "video"
				}
			case *tg.DocumentAttributeAudio:
				attrs = append(attrs, "Audio")
				info.Duration = at.Duration
				if at.Voice {
					kind = "voice"
					// The envelope Telegram already carries, kept as it arrived.
					if len(at.Waveform) > 0 {
						info.Waveform = append([]byte(nil), at.Waveform...)
					}
				} else {
					kind = "audio"
					if info.Name == "" {
						info.Name = at.Title
					}
				}
			case *tg.DocumentAttributeSticker:
				attrs = append(attrs, "Sticker")
				kind = "sticker"
			case *tg.DocumentAttributeAnimated:
				attrs = append(attrs, "Animated")
				kind = "gif"
			}
		}
		// A sticker that happens to be animated carries both attributes, and
		// the order they arrive in used to decide the kind. Sticker wins: an
		// animated sticker is a sticker, not a gif.
		if kind == "gif" && contains(strings.Join(attrs, ","), "Sticker") {
			kind = "sticker"
		}
		if info.Mime == "image/gif" && kind == "file" {
			kind = "gif"
		}
		// A photo sent "as a file" arrives as a document with no photo
		// attributes. Classifying it by mime and ImageSize is the difference
		// between an image and a file card carrying a filename.
		if kind == "file" && (hasImageSize || strings.HasPrefix(info.Mime, "image/")) {
			kind = "photo"
		}
		info.Kind = kind
		// The file name and the attribute struct are what a person named the
		// file; the log leaves the machine when diagnostics are copied, so it
		// carries the shape of the document and not its name.
		if diag.Enabled(diag.LevelDebug) {
			log.Printf("media: doc id=%d mime=%q kind=%s name_len=%d", doc.ID, info.Mime, kind, len([]rune(info.Name)))
		}
		return kind, info

	case *tg.MessageMediaWebPage:
		if v == nil {
			return "", MediaInfo{}
		}
		switch wp := v.Webpage.(type) {
		case *tg.WebPage:
			if wp != nil {
				// The URL is carried so a preview with no site name and no title
				// still has something to say. Without it the page drew an empty
				// bubble, which is the one thing a message must never do. The
				// description and the picture are the rest of the card: the same
				// flat fields a photo message carries, reached by the same
				// thumbnail path rather than a second one.
				info := MediaInfo{Kind: "page", Name: wp.Title, Mime: wp.SiteName, URL: wp.URL, Description: wp.Description}
				if wp.Photo != nil {
					if ph, ok := wp.Photo.AsNotEmpty(); ok && ph != nil {
						info = withPhotoFields(info, ph)
					}
				}
				return "page", info
			}
		case *tg.WebPagePending:
			// Still being generated. The preview arrives later; until then this
			// is a loading state, not a message Telegram withheld.
			return "page", MediaInfo{Kind: "page", Pending: true}
		}
		// WebPageEmpty and anything else terminal: nothing is coming.
		return "", MediaInfo{}
	case *tg.MessageMediaGeo:
		if v == nil {
			return "geo", MediaInfo{Kind: "geo"}
		}
		return "geo", MediaInfo{Kind: "geo", Location: locationFromTG(v.Geo, false, 0)}
	case *tg.MessageMediaGeoLive:
		if v == nil {
			return "geo", MediaInfo{Kind: "geo"}
		}
		return "geo", MediaInfo{Kind: "geo", Location: locationFromTG(v.Geo, true, v.Period)}
	case *tg.MessageMediaVenue:
		info := MediaInfo{Kind: "geo"}
		if v != nil {
			info.Location = locationFromTG(v.Geo, false, 0)
			venue := VenueInfo{Title: strings.TrimSpace(v.Title), Address: strings.TrimSpace(v.Address)}
			if venue.Title != "" || venue.Address != "" {
				info.Venue = &venue
			}
		}
		return "geo", info
	case *tg.MessageMediaContact:
		if v == nil {
			return "contact", MediaInfo{Kind: "contact"}
		}
		return "contact", MediaInfo{Kind: "contact", Contact: &ContactInfo{
			Name:  strings.TrimSpace(strings.Join([]string{v.FirstName, v.LastName}, " ")),
			Phone: strings.TrimSpace(v.PhoneNumber),
			User:  v.UserID,
		}}
	case *tg.MessageMediaPoll:
		// A poll is its question, its answers and its votes. Sending only the
		// kind drew a card that said "Poll", showed nothing from cache and left
		// no way to vote.
		return "poll", MediaInfo{Kind: "poll", Poll: pollInfoFromTG(v)}
	case *tg.MessageMediaDice:
		// The whole point of a dice message is the number it landed on, so the
		// value and the game travel with the card: a page that cannot fetch the
		// animation still shows what the roll was, and a value of 0 means the
		// roll is still running on Telegram's side.
		return "dice", MediaInfo{Kind: "dice", Emoticon: v.Emoticon, Value: v.Value, Pending: v.Value == 0 && v.Emoticon != ""}
	case *tg.MessageMediaEmpty:
		return "", MediaInfo{}
	}
	// Keep a generic card for media formats this build does not support.
	// Do not flatten their captions into indistinguishable text messages.
	// Name the kind Telegram sent when this build knows the constructor, so the
	// card says "A story: Uno cannot show this kind of message yet." rather
	// than a generic attachment label.
	return "unsupported", MediaInfo{Kind: "unsupported", Name: unsupportedMediaName(media)}
}

// unsupportedMediaName names a media constructor this build classifies as
// unsupported, in words a person recognises. Empty when the constructor is
// not one of the known shapes, and the card then falls back to its generic
// "Uno cannot show this kind of message yet." sentence.
func unsupportedMediaName(media tg.MessageMediaClass) string {
	switch m := media.(type) {
	case *tg.MessageMediaStory:
		return "story"
	case *tg.MessageMediaGiveaway:
		return "giveaway"
	case *tg.MessageMediaGiveawayResults:
		return "giveawayresults"
	case *tg.MessageMediaInvoice:
		return "invoice"
	case *tg.MessageMediaGame:
		return "game"
	case *tg.MessageMediaPaidMedia:
		return "paidmedia"
	case *tg.MessageMediaToDo:
		return "todo"
	case *tg.MessageMediaUnsupported:
		_ = m
		return "unsupported"
	case *tg.MessageMediaWidget:
		return "widget"
	case *tg.MessageMediaVideoStream:
		return "videostream"
	}
	return ""
}

// rowPreviewWidth is how wide a photo row draws a picture at the window's
// default size, so a preview narrower than this is one the row would have to
// upscale. The page does not tell the core its row width, so this is observed
// rather than passed: 384 is the picture's width in the message column at the
// default window, taken from the rendered row. It is a default, not a promise -
// a wider window or a scaled display draws a wider row - and it is the best a
// core that is never told the width can do. A size at or above it covers the
// row; a size below it is still better than the photograph when nothing covers.
const rowPreviewWidth = 384

// photoSizeCounters answers one question about what Telegram sends: how many
// photographs arrive with no size inside a 320 box, which is the path where a
// row used to be handed the whole picture. It counts every photo and prints one
// line every photoStatsEvery, so the answer exists without the log filling up.
type photoSizeCounters struct {
	mu          sync.Mutex
	photos      int
	withPreview int
	noPreview   int
	fullW       int
	fullH       int
	previewW    int
	previewH    int
	previewByte int64
}

// photoStatsEvery is how many photos pass between summary lines. Two hundred is
// a channel's worth: rare enough that an ordinary session logs nothing, and
// soon enough that a long scroll through photographs answers the question.
const photoStatsEvery = 200

var photoSizes photoSizeCounters

// observe counts one photo and says whether a summary is due. The line carries
// numbers only - counts and dimensions - because a string here could carry
// anything, and the rule that keeps content out of the log refuses one.
func (c *photoSizeCounters) observe(fullW, fullH, previewW, previewH int, previewBytes int64, found bool) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.photos++
	if found {
		c.withPreview++
		c.previewW, c.previewH, c.previewByte = previewW, previewH, previewBytes
	} else {
		c.noPreview++
	}
	c.fullW, c.fullH = fullW, fullH
	if c.photos%photoStatsEvery != 0 {
		return "", false
	}
	return fmt.Sprintf("uno: photos n=%d preview=%d none=%d full=%dx%d preview=%dx%d bytes=%d",
		c.photos, c.withPreview, c.noPreview, c.fullW, c.fullH, c.previewW, c.previewH, c.previewByte), true
}

// photoPreviewSize answers the dimensions and byte count of the size a preview
// will use, and zeroes when there is none. It exists so the log line carries
// numbers rather than a formatted list: the rule that keeps content out of the
// log refuses a string, and dimensions are what the count needs anyway.
func photoPreviewSize(sizes []tg.PhotoSizeClass, previewType string) (w, h int, bytes int64) {
	if previewType == "" {
		return 0, 0, 0
	}
	for _, size := range sizes {
		kind, sw, sh, sbytes := downloadedPhotoSize(size)
		if kind == previewType {
			return sw, sh, sbytes
		}
	}
	return 0, 0, 0
}

func downloadedPhotoSize(size tg.PhotoSizeClass) (kind string, w, h int, bytes int64) {
	switch v := size.(type) {
	case *tg.PhotoSize:
		if v != nil {
			return v.Type, v.W, v.H, int64(v.Size)
		}
	case *tg.PhotoSizeProgressive:
		if v != nil {
			if n := len(v.Sizes); n > 0 {
				bytes = int64(v.Sizes[n-1])
			}
			return v.Type, v.W, v.H, bytes
		}
	}
	return "", 0, 0, 0
}

// entityInfo is the flattened form of a Telegram message entity: the UI needs
// the style and the span, nothing else.
type entityInfo struct {
	Type string `json:"t"`
	Off  int    `json:"o"`
	Len  int    `json:"l"`
	URL  string `json:"u,omitempty"`
	Lang string `json:"lang,omitempty"`
	// Doc is a custom emoji's document id. The text already holds the plain
	// emoji the entity wraps, so a page that cannot draw the document still
	// shows something real.
	Doc string `json:"doc,omitempty"`
	// Collapsed marks a blockquote Telegram sends folded up. It is the same
	// style with a control the page has to draw.
	Collapsed bool `json:"collapsed,omitempty"`
	// Date is a formatted date's instant, in Unix seconds, so the page can keep
	// the moment the same even when it draws the text itself.
	Date int64 `json:"date,omitempty"`
}

// entitiesToJSON keeps the styling spans of a message so the UI can render
// bold, links and code instead of flat text. Offsets are UTF-16 code units,
// the same unit JavaScript strings use.
func entitiesToJSON(list []tg.MessageEntityClass) string {
	if len(list) == 0 {
		return ""
	}
	out := make([]entityInfo, 0, len(list))
	span := func(e tg.MessageEntityClass) (int, int) {
		switch v := e.(type) {
		case *tg.MessageEntityMention:
			return v.Offset, v.Length
		case *tg.MessageEntityMentionName:
			return v.Offset, v.Length
		case *tg.MessageEntityHashtag:
			return v.Offset, v.Length
		case *tg.MessageEntityBotCommand:
			return v.Offset, v.Length
		case *tg.MessageEntityEmail:
			return v.Offset, v.Length
		}
		return 0, 0
	}
	for _, e := range list {
		switch v := e.(type) {
		case *tg.MessageEntityBold:
			out = append(out, entityInfo{Type: "bold", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityItalic:
			out = append(out, entityInfo{Type: "italic", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityUnderline:
			out = append(out, entityInfo{Type: "underline", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityStrike:
			out = append(out, entityInfo{Type: "strike", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityCode:
			out = append(out, entityInfo{Type: "code", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityPre:
			out = append(out, entityInfo{Type: "pre", Off: v.Offset, Len: v.Length, Lang: v.Language})
		case *tg.MessageEntityBlockquote:
			out = append(out, entityInfo{Type: "quote", Off: v.Offset, Len: v.Length, Collapsed: v.Collapsed})
		case *tg.MessageEntitySpoiler:
			out = append(out, entityInfo{Type: "spoiler", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityTextURL:
			out = append(out, entityInfo{Type: "texturl", Off: v.Offset, Len: v.Length, URL: v.URL})
		case *tg.MessageEntityURL:
			out = append(out, entityInfo{Type: "url", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityMention, *tg.MessageEntityMentionName:
			o, l := span(e)
			out = append(out, entityInfo{Type: "mention", Off: o, Len: l})
		case *tg.MessageEntityHashtag:
			o, l := span(e)
			out = append(out, entityInfo{Type: "hashtag", Off: o, Len: l})
		case *tg.MessageEntityBotCommand:
			o, l := span(e)
			out = append(out, entityInfo{Type: "command", Off: o, Len: l})
		case *tg.MessageEntityEmail:
			o, l := span(e)
			out = append(out, entityInfo{Type: "email", Off: o, Len: l})
		case *tg.MessageEntityCashtag:
			out = append(out, entityInfo{Type: "cashtag", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityBankCard:
			out = append(out, entityInfo{Type: "bankcard", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityPhone:
			out = append(out, entityInfo{Type: "phone", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityTonAddress:
			out = append(out, entityInfo{Type: "tonaddress", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityFormattedDate:
			// The text carries the date Telegram formatted; the instant travels
			// with it so the page can keep the same moment in its own locale
			// rather than showing a raw value.
			out = append(out, entityInfo{Type: "date", Off: v.Offset, Len: v.Length, Date: int64(v.Date)})
		case *tg.MessageEntityDiffInsert:
			out = append(out, entityInfo{Type: "diffadd", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityDiffDelete:
			out = append(out, entityInfo{Type: "diffdel", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityDiffReplace:
			out = append(out, entityInfo{Type: "diffreplace", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityUnknown:
			// The API sends this for a type newer than this build. Plain is what
			// it means, and it is the only entity where plain is correct.
			out = append(out, entityInfo{Type: "unknown", Off: v.Offset, Len: v.Length})
		case *tg.MessageEntityCustomEmoji:
			// 64-bit document id, so it travels as a string for the same reason
			// a reaction's does: a JS number would round it to another document.
			out = append(out, entityInfo{Type: "custom", Off: v.Offset, Len: v.Length,
				Doc: strconv.FormatInt(v.DocumentID, 10)})
		}
	}
	if len(out) == 0 {
		return ""
	}
	b, err := json.Marshal(out)
	if err != nil {
		return ""
	}
	return string(b)
}

func unpackMessages(res tg.MessagesMessagesClass) ([]*tg.Message, []tg.UserClass, []tg.ChatClass) {
	var raw []tg.MessageClass
	var users []tg.UserClass
	var chats []tg.ChatClass
	switch v := res.(type) {
	case *tg.MessagesMessages:
		raw, users, chats = v.Messages, v.Users, v.Chats
	case *tg.MessagesMessagesSlice:
		raw, users, chats = v.Messages, v.Users, v.Chats
	case *tg.MessagesChannelMessages:
		raw, users, chats = v.Messages, v.Users, v.Chats
	}
	out := make([]*tg.Message, 0, len(raw))
	for _, mc := range raw {
		if msg, ok := mc.(*tg.Message); ok {
			out = append(out, msg)
		}
	}
	return out, users, chats
}

// ErrHistoryRefillStale says an already-started history request crossed a
// confirmed local auto-delete and its contents were not applied.
var ErrHistoryRefillStale = errors.New("chat history changed while it was loading")

// ErrStandInDeleteForEveryone is what "delete for everyone" gets when the
// message is still one this machine wrote before Telegram gave it an id. The
// message reached the other side; its copy cannot be reached from here, and
// saying it was deleted would be a claim about something that did not happen.
var ErrStandInDeleteForEveryone = errors.New("this message is still being confirmed by Telegram, so it cannot be deleted for everyone yet")

// MessagePage carries an exclusive server history cursor independently of
// the number and age of the rows Uno can display.
type MessagePage struct {
	Messages   []store.Message
	NextBefore int
}

// History refreshes a page for the background dialog catch-up.
func (m *Manager) History(ctx context.Context, peerKey string, before, limit int) ([]store.Message, error) {
	page, err := m.HistoryPage(ctx, peerKey, before, limit)
	return page.Messages, err
}

// HistoryPage loads one scoped page for a user-visible conversation.
func (m *Manager) HistoryPage(ctx context.Context, peerKey string, before, limit int) (MessagePage, error) {
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return MessagePage{}, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return m.readMessagePage(ctx, client.API(), peerKey, before, limit, current)
}

func (m *Manager) readMessagePage(ctx context.Context, rpc historyReadRPC, peerKey string, before, limit int,
	current func() bool,
) (MessagePage, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return MessagePage{}, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	refill := m.st.CollectRefillEpoch()
	res, err := m.historyRead(ctx, rpc, &tg.MessagesGetHistoryRequest{
		Peer: ip, OffsetID: before, Limit: limit,
	}, current)
	if err != nil {
		return MessagePage{}, err
	}

	modified, ok := res.AsModified()
	if !ok {
		return MessagePage{}, errChannelRead
	}
	msgs, users, chats := unpackMessages(res)
	raw := modified.GetMessages()
	var cursor int
	unavailable := make(map[int]bool)
	acceptable := func(id int) bool { return id > 0 && (before == 0 || id < before) }
	exactPeer := func(peer tg.PeerClass) bool {
		switch p := peer.(type) {
		case *tg.PeerUser:
			if p == nil {
				return false
			}
		case *tg.PeerChat:
			if p == nil {
				return false
			}
		case *tg.PeerChannel:
			if p == nil {
				return false
			}
		}
		key, ok := PeerKey(peer)
		return ok && key == peerKey
	}
	keepCursor := func(id int) {
		if acceptable(id) && (cursor == 0 || id < cursor) {
			cursor = id
		}
	}
	for _, item := range raw {
		switch v := item.(type) {
		case *tg.MessageEmpty:
			// A peerless placeholder can still advance this exact peer request.
			// It does not authorize looking up or painting a cached body.
			if v != nil && acceptable(v.ID) && (v.PeerID == nil || exactPeer(v.PeerID)) {
				unavailable[v.ID] = true
				keepCursor(v.ID)
			}
		case *tg.Message:
			if v != nil && exactPeer(v.PeerID) {
				keepCursor(v.ID)
			}
		case *tg.MessageService:
			if v != nil && exactPeer(v.PeerID) {
				keepCursor(v.ID)
			}
		}
	}
	if len(raw) != 0 && cursor == 0 {
		// A repeated or malformed page is not proof that history ended.
		return MessagePage{}, errors.New("Telegram did not return an older history page. Try again.")
	}

	var page MessagePage
	applied, err := m.st.ApplyRefillIfCurrent(refill, func(write func(store.Message) error) error {
		if ctx.Err() != nil || !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil || !acceptable(msg.ID) || !exactPeer(msg.PeerID) || unavailable[msg.ID] {
				continue
			}
			if err := write(m.messageForCache(peerKey, msg)); err != nil {
				return err
			}
		}
		for _, msg := range unpackServices(res) {
			if msg == nil || !acceptable(msg.ID) || !exactPeer(msg.PeerID) || unavailable[msg.ID] {
				continue
			}
			// The guarded writer inserts service rows without overwriting an
			// ordinary message and without reinstating a concurrent removal.
			if err := m.cacheServiceUsing(peerKey, msg, write); err != nil {
				return err
			}
		}

		rows, err := m.st.Messages(peerKey, before, limit)
		if err != nil {
			return err
		}
		page.NextBefore = cursor
		if cursor > 0 && len(rows) == limit && rows[0].MsgID > cursor {
			// Additional cached rows may fill the display limit inside the
			// wire page. Continue from the displayed boundary in that case
			// rather than skipping fetched rows that did not fit.
			page.NextBefore = rows[0].MsgID
		}
		for _, row := range rows {
			if (cursor > 0 && row.MsgID < cursor) || unavailable[row.MsgID] {
				continue
			}
			page.Messages = append(page.Messages, row)
		}
		return nil
	})
	if err != nil {
		return MessagePage{}, err
	}
	if !applied {
		return MessagePage{}, ErrHistoryRefillStale
	}
	if ctx.Err() != nil || !current() {
		return MessagePage{}, errStaleLinkRead
	}
	return page, nil
}

// HistoryAfter loads the page of messages newer than afterID, caches it, and
// returns it oldest-first from the cache. A reader who landed on an unread
// boundary walks downward with this; Telegram's getHistory reads newest-first,
// so OffsetID=afterID with AddOffset=-limit starts the window at the messages
// immediately newer than afterID.
func (m *Manager) HistoryAfter(ctx context.Context, peerKey string, afterID, limit int) ([]store.Message, error) {
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return nil, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return m.historyAfterPage(ctx, client.API(), peerKey, afterID, limit, current)
}

func (m *Manager) historyAfterPage(ctx context.Context, rpc historyReadRPC, peerKey string, afterID, limit int,
	current func() bool,
) ([]store.Message, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	if afterID <= 0 {
		afterID = 1
	}
	refill := m.st.CollectRefillEpoch()
	res, err := m.historyRead(ctx, rpc, &tg.MessagesGetHistoryRequest{
		Peer: ip, OffsetID: afterID, AddOffset: -limit, Limit: limit, MinID: afterID,
	}, current)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	msgs, users, chats := unpackMessages(res)
	services := unpackServices(res)
	applied, err := m.st.ApplyRefillIfCurrent(refill, func(write func(store.Message) error) error {
		if !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil {
				continue
			}
			if _, channel := ip.(*tg.InputPeerChannel); channel {
				if actualPeer, ok := PeerKey(msg.PeerID); !ok || actualPeer != peerKey {
					continue
				}
			}
			if err := write(m.messageForCache(peerKey, msg)); err != nil {
				return err
			}
		}
		for _, svc := range services {
			if actualPeer, ok := PeerKey(svc.PeerID); !ok || actualPeer != peerKey {
				continue
			}
			if err := m.cacheServiceUsing(peerKey, svc, write); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if !applied {
		return nil, ErrHistoryRefillStale
	}
	return m.st.MessagesAfter(peerKey, afterID, limit)
}

// HistoryAround opens an exact linked message not already in the local cache.
// Telegram history is newest-first and AddOffset moves the window above the
// anchor so the anchor itself and nearby newer messages are included.
func (m *Manager) HistoryAround(ctx context.Context, peerKey string, id int) ([]store.Message, error) {
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return nil, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	return m.historyAroundPage(ctx, client.API(), peerKey, id, current)
}

func (m *Manager) historyAroundPage(ctx context.Context, rpc historyReadRPC, peerKey string, id int,
	current func() bool,
) ([]store.Message, error) {
	rows, _, err := m.historyWindow(ctx, rpc, peerKey, id, false, current)
	return rows, err
}

// HistoryUnread uses the same bounded live window as a linked post. Only an
// unread landing may advance over a gap in Telegram's message IDs.
func (m *Manager) HistoryUnread(ctx context.Context, peerKey string, first int) ([]store.Message, int, error) {
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return nil, 0, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	return m.historyWindow(ctx, client.API(), peerKey, first, true, current)
}

func (m *Manager) historyWindow(ctx context.Context, rpc historyReadRPC, peerKey string, id int,
	unread bool, current func() bool,
) ([]store.Message, int, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return nil, 0, err
	}
	refill := m.st.CollectRefillEpoch()
	res, err := m.historyRead(ctx, rpc, &tg.MessagesGetHistoryRequest{
		Peer: ip, OffsetID: id, AddOffset: -20, Limit: 41,
	}, current)
	if err != nil {
		return nil, 0, humanError(err)
	}
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	msgs, users, chats := unpackMessages(res)
	services := unpackServices(res)
	// For a gap we require the live response to straddle the requested
	// boundary. A later cached row, or an isolated page of newer posts, cannot
	// establish what the first unread post was.
	var live map[int]bool
	if unread {
		live = make(map[int]bool, len(msgs)+len(services))
	}
	found := false
	applied, err := m.st.ApplyRefillIfCurrent(refill, func(write func(store.Message) error) error {
		if !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil {
				continue
			}
			if actualPeer, ok := PeerKey(msg.PeerID); !ok || actualPeer != peerKey {
				continue
			}
			if err := write(m.messageForCache(peerKey, msg)); err != nil {
				return err
			}
			if unread {
				live[msg.ID] = true
			}
			found = found || msg.ID == id
		}
		for _, svc := range services {
			if actualPeer, ok := PeerKey(svc.PeerID); !ok || actualPeer != peerKey {
				continue
			}
			if err := m.cacheServiceUsing(peerKey, svc, write); err != nil {
				return err
			}
			if svc.TTLPeriod <= 0 {
				if unread {
					live[svc.ID] = true
				}
				found = found || svc.ID == id
			}
		}
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	if !applied {
		return nil, 0, ErrHistoryRefillStale
	}
	sparse := unread && !found
	if sparse {
		prior, next := false, 0
		for n := range live {
			if n > 0 && n < id {
				prior = true
			}
			if n > id && n <= 1<<31-1 && (next == 0 || n < next) {
				next = n
			}
		}
		if prior && next > 0 {
			id, found = next, true
		}
	}
	if !found {
		return nil, 0, nil // do not open a stale cached result after a live miss
	}
	rows, err := m.st.MessagesAround(peerKey, id, 20)
	if err != nil {
		return nil, 0, err
	}
	if sparse {
		// Never reintroduce stale local messages in the gap we just verified.
		kept := rows[:0]
		for _, row := range rows {
			if live[row.MsgID] {
				kept = append(kept, row)
			}
		}
		rows = kept
	}
	for _, row := range rows {
		if row.MsgID == id {
			return rows, id, nil
		}
	}
	return nil, 0, nil // a suppressed service replay cannot reopen a missing anchor
}

// SendText sends a message and returns the cached copy. A silent send asks
// Telegram to deliver the message silently; whether the other side is actually
// quiet is Telegram's to decide and is not verified here.
//
// effect is the id of a message effect to play on the receiving side, or 0 for
// none. It is checked before anything is sent, so a bad id never reaches the
// wire attached to a message that would otherwise have been fine.
func (m *Manager) SendText(ctx context.Context, peerKey string, text string, replyTo int, silent bool, entities []TextEntity, effect int64) (store.Message, error) {
	if err := ValidMessageText(text); err != nil {
		return store.Message{}, err
	}
	if err := checkEffect(effect); err != nil {
		return store.Message{}, err
	}
	// Refused before anything is sent: a span that does not fit the text would
	// otherwise put a message on the wire whose formatting points past its end.
	styled, err := TextEntities(text, entities)
	if err != nil {
		return store.Message{}, err
	}
	if m.client == nil {
		return store.Message{}, errors.New("not connected to Telegram yet, try again in a moment")
	}
	ip, err := m.outgoingPeer(peerKey)
	if err != nil {
		return store.Message{}, err
	}
	randomID := m.beginStandInSend()
	defer m.endStandInSend(randomID)
	req := sendTextRequest(ip, text, replyTo, randomID, silent, styled, effect)
	res, err := m.client.API().MessagesSendMessage(ctx, req)
	if err != nil {
		return store.Message{}, err
	}
	if msg := m.messageForSendReply(res, randomID, peerKey); msg != nil {
		sm := m.cacheMessage(peerKey, msg)
		_ = m.st.TouchDialog(peerKey, msg.ID, int64(msg.Date), 0)
		return sm, nil
	}
	// Telegram took the message; the update just did not ride along with the
	// reply. Keep it on screen as sent instead of asking the user to reopen.
	// The local copy carries the same spans, so the bubble does not lose its
	// styling when the server's copy replaces it.
	//
	// messageForSendReply already retained the exact reply ID, if present,
	// so the stand-in can use it even when there is no matching message.
	sm := m.standInMessage(peerKey, randomID, text, "", "", replyTo)
	if len(styled) > 0 {
		sm.Entities = entitiesToJSON(styled)
		_ = m.st.UpsertMessage(sm)
	}
	return sm, nil
}

// sendTextRequest builds the request SendText puts on the wire. It is separate
// so the flags that decide how the message lands - the reply it answers and
// whether it arrives without a sound - can be checked without a Telegram
// connection.
func sendTextRequest(peer tg.InputPeerClass, text string, replyTo int, randomID int64, silent bool, entities []tg.MessageEntityClass, effect int64) *tg.MessagesSendMessageRequest {
	req := &tg.MessagesSendMessageRequest{
		Peer:     peer,
		Message:  text,
		RandomID: randomID,
	}
	// Styled text travels with the message it belongs to. Telegram measures the
	// spans in UTF-16 code units, the same unit the page counted them in.
	if len(entities) > 0 {
		req.SetEntities(entities)
	}
	if replyTo > 0 {
		req.SetReplyTo(&tg.InputReplyToMessage{ReplyToMsgID: replyTo})
	}
	if silent {
		req.SetSilent(true)
	}
	// Only a real id is set: the field is conditional, and setting a zero would
	// put an effect block on the wire that names no effect.
	if effect != 0 {
		req.SetEffect(effect)
	}
	return req
}

func messageFromUpdates(res tg.UpdatesClass) *tg.Message {
	var ups []tg.UpdateClass
	switch v := res.(type) {
	case *tg.Updates:
		ups = v.Updates
	case *tg.UpdatesCombined:
		ups = v.Updates
	}
	for _, u := range ups {
		if nu, ok := u.(*tg.UpdateNewMessage); ok {
			if msg, ok := nu.Message.(*tg.Message); ok {
				return msg
			}
		}
	}
	return nil
}

// sendMediaRequest builds the request that carries an attachment. It is
// separate for the same reason sendTextRequest is: the flags that decide how
// the message lands - including whether it arrives without a sound - can be
// checked without an upload, a client or a Telegram connection.
func sendMediaRequest(peer tg.InputPeerClass, media tg.InputMediaClass, caption string, randomID int64, silent bool) *tg.MessagesSendMediaRequest {
	req := &tg.MessagesSendMediaRequest{
		Peer:     peer,
		Media:    media,
		Message:  caption,
		RandomID: randomID,
	}
	if silent {
		req.SetSilent(true)
	}
	return req
}

// ErrUploadOffline means the upload did not start because no client existed.
var ErrUploadOffline = errors.New("Telegram is not connected")

// ErrUploadNotSubmitted means the file was never submitted to the chat. File
// parts may have been staged on Telegram, but MessagesSendMedia was not called.
var ErrUploadNotSubmitted = errors.New("attachment was not submitted to the chat")

// SendFile uploads a local file and sends it to a chat. A silent send asks
// Telegram to deliver it silently, the same request flag a text send sets.
func (m *Manager) SendFile(ctx context.Context, peerKey string, path string, name string, mime string, caption string, silent bool) (store.Message, error) {
	return m.sendUpload(ctx, peerKey, path, name, mime, caption, uploadShape{}, silent, nil)
}

// SendAudio uploads an audio file and asks Telegram to treat it as a music
// track (DocumentAttributeAudio) instead of a generic document. Duration is in
// seconds and is clamped to the range Telegram accepts.
func (m *Manager) SendAudio(ctx context.Context, peerKey, path, name, mime, caption string, duration int, silent bool, waveform []byte) (store.Message, error) {
	if duration < 0 {
		duration = 0
	} else if duration > 86400 {
		duration = 86400
	}
	return m.sendUpload(ctx, peerKey, path, name, mime, caption, uploadShape{audio: true, duration: duration, waveform: waveform}, silent, nil)
}

// uploadSession snapshots the account an upload belongs to and returns a guard
// that answers whether it is still that account. A video is admitted under this
// snapshot, probed against the caller's context, and re-checked before the
// bytes are staged and again at settlement - so an account that was retired or
// switched while the file was being measured cannot leave a stale upload
// behind, and the outcome is recorded against the account it started under.
func (m *Manager) uploadSession(ctx context.Context) (*telegram.Client, func() bool) {
	m.mu.Lock()
	client, self, epoch, run := m.client, m.self, m.vaultScanEpoch, m.runContext
	ready := m.state == StateReady && m.logoutCleanup == 0
	m.mu.Unlock()
	if !ready || client == nil || self == nil || self.ID <= 0 || run == nil || run.Err() != nil || ctx.Err() != nil {
		return nil, func() bool { return false }
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && run.Err() == nil && m.runContext != nil && m.runContext.Err() == nil &&
			m.client == client && m.self == self && m.vaultScanEpoch == epoch &&
			m.state == StateReady && m.logoutCleanup == 0
	}
	return client, current
}

// VideoMime reports whether Telegram can play these bytes inline. The set is
// the same one the composer previews, and it is the whole set that gets a video
// attribute: a container Telegram cannot play would be worse as a video than as
// a file.
func VideoMime(mime string) bool {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "video/mp4", "video/webm", "video/ogg":
		return true
	}
	return false
}

// VideoSizeBounds are the widest and tallest a video may declare. Telegram
// lays the message out from these numbers, so an implausible one is refused
// rather than clamped: a clamped size is a picture nobody measured.
const (
	MaxVideoSide = 16384
	MaxVideoSecs = 86400
)

// SendVideo uploads a video and tells Telegram it is one. Telegram classifies
// an upload by its document attributes, not by its mime type: a video sent with
// only a filename attribute is stored and shown as an animation, which is why a
// video used to arrive looking like a GIF. The pixel size comes from the caller
// when the composer measured it, and from the file itself when it did not.
func (m *Manager) SendVideo(ctx context.Context, peerKey, path, name, mime, caption string, duration, width, height int, silent bool) (store.Message, error) {
	if duration < 0 {
		duration = 0
	} else if duration > MaxVideoSecs {
		duration = MaxVideoSecs
	}
	_, current := m.uploadSession(ctx)
	if !current() {
		return store.Message{}, ErrUploadOffline
	}
	if !videoSizePlausible(width, height) {
		width, height = 0, 0
		// The caller's context, not a background one: the probe runs before the
		// upload is admitted, and a cancelled send must not wait for a file walk.
		if probed, err := media.ProbeMP4Context(ctx, path); err == nil {
			width, height = probed.Width, probed.Height
			if duration == 0 {
				duration = probed.Duration
			}
		}
	}
	// The file's own duration goes through the same clamp as the composer's: a
	// container can state a number Telegram will not accept, and the probe is
	// the path that would carry it straight past the check above.
	if duration < 0 {
		duration = 0
	} else if duration > MaxVideoSecs {
		duration = MaxVideoSecs
	}
	// The account that admitted the upload has to still be the account sending
	// it: the probe reads a file and an account switch can happen inside that.
	if !current() {
		return store.Message{}, ErrUploadNotSubmitted
	}
	if !videoSizePlausible(width, height) {
		// No size to lay the video out with. Sending the video attribute with a
		// zero size would draw a squashed picture, so the file goes as a plain
		// document and the miss is recorded. DocumentAttributeAnimated is never
		// sent: the fix for a video that looked like a GIF cannot be a path that
		// makes one.
		diag.Warnf(diag.OpUpload, peerKey, "video with no readable size sent as a file (mime %s)", mime)
		return m.sendUpload(ctx, peerKey, path, name, mime, caption, uploadShape{document: true}, silent, current)
	}
	return m.sendUpload(ctx, peerKey, path, name, mime, caption,
		uploadShape{video: true, duration: duration, width: width, height: height}, silent, current)
}

// videoSizePlausible reports whether both sides are a size Telegram can lay a
// video out with.
func videoSizePlausible(width, height int) bool {
	return width > 0 && height > 0 && width <= MaxVideoSide && height <= MaxVideoSide
}

func (m *Manager) sendUpload(ctx context.Context, peerKey, path, name, mime, caption string, shape uploadShape, silent bool, allowed func() bool) (store.Message, error) {
	// Before anything is uploaded: a caption over the ceiling costs the whole
	// file and is refused by Telegram only after it arrives.
	if err := ValidCaption(caption); err != nil {
		return store.Message{}, err
	}
	client := m.connectedClient()
	if client == nil {
		return store.Message{}, ErrUploadOffline
	}
	// Saved Messages needs InputPeerSelf even before a local dialog exists.
	ip, err := m.outgoingPeer(peerKey)
	if err != nil {
		return store.Message{}, fmt.Errorf("%w: %w", ErrUploadNotSubmitted, err)
	}
	return m.sendFile(ctx, fileSend{client: client, target: ip, peer: peerKey, path: path, name: name, mime: mime, caption: caption, shape: shape, silent: silent, allowed: allowed})
}

// uploadShape says how Telegram should classify an upload. Every field here is
// something measured: a duration the recorder timed, a size read from the file.
// Telegram classifies by attribute, so a video with no video attribute is an
// animation, and that is the whole bug this type exists to prevent.
type uploadShape struct {
	audio bool
	video bool
	// document forces the bytes to travel as a file. A video whose size nothing
	// could measure has no video attribute to send and must not be left to
	// Telegram's mime guess, which is what classified it as an animation in the
	// first place: ForceFile makes it a file, which is the only honest outcome
	// when the layout numbers are missing.
	document bool
	duration int
	width    int
	height   int
	// waveform is the envelope this device measured while recording, in the same
	// one-byte-per-slice form Telegram uses, so the other side gets a real shape.
	waveform []byte
}

type fileSend struct {
	client                          *telegram.Client
	target                          tg.InputPeerClass
	source                          *os.File
	peer, path, name, mime, caption string
	allowed                         func() bool
	size                            int64
	document                        bool
	silent                          bool
	// shape is how Telegram should classify these bytes. Audio and video each
	// need their own attribute; a document with neither is a plain file.
	shape uploadShape
}

// attachmentBasename keeps only the selected filename. Callers can supply
// Windows or POSIX path syntax, regardless of the host that stages the bytes.
func attachmentBasename(name string) string {
	if i := strings.LastIndexAny(name, "/\\"); i >= 0 {
		name = name[i+1:]
	}
	if len(name) >= 2 && name[1] == ':' &&
		(name[0] >= 'A' && name[0] <= 'Z' || name[0] >= 'a' && name[0] <= 'z') {
		name = name[2:]
	}
	if name == "." || name == ".." || strings.TrimSpace(name) == "" || strings.ContainsAny(name, "\x00\r\n") {
		return "file"
	}
	return name
}

func (m *Manager) sendFile(ctx context.Context, req fileSend) (store.Message, error) {
	canSend := func() bool { return ctx.Err() == nil && (req.allowed == nil || req.allowed()) }
	if !canSend() {
		return store.Message{}, ErrUploadNotSubmitted
	}
	if err := m.currentUploadWait(req.client); err != nil {
		return store.Message{}, err
	}
	source := req.source
	var size int64
	var err error
	if source != nil {
		size, err = uploadFileSize(source, req.size)
		// The staged owner keeps the same descriptor open until Send returns.
	} else {
		source, size, err = openUpload(req.path, req.size)
		if err == nil {
			defer source.Close()
		}
	}
	if err != nil {
		return store.Message{}, fmt.Errorf("%w: %w", ErrUploadNotSubmitted, err)
	}
	if !req.document && size > SingleRequestUploadLimit {
		return store.Message{}, &UploadSizeLimit{Bytes: SingleRequestUploadLimit}
	}
	// Use the same safe name in Telegram’s input file, its attributes, and the local preview.
	req.name = attachmentBasename(req.name)
	up := uploader.NewUploader(req.client.API())
	if req.document {
		up = req.client.Uploader().WithPartSize(uploader.MaximumPartSize)
	}
	var progress *uploadTracker
	if report := UploadReporterFrom(ctx); report != nil && ctx.Err() == nil {
		progress = &uploadTracker{report: report, total: size}
		up.WithProgress(progress)
		report(UploadProgress{Stage: "uploading", Total: size})
	}
	file, err := up.Upload(ctx, uploader.NewUpload(req.name, source, size))
	if err != nil {
		return store.Message{}, fmt.Errorf("%w: upload: %w", ErrUploadNotSubmitted, m.noteUploadWait(req.client, err))
	}
	var media tg.InputMediaClass
	kind := "document"
	forcedFile := req.document || req.shape.document
	if !forcedFile && !req.shape.audio && !req.shape.video && strings.HasPrefix(req.mime, "image/") && req.mime != "image/gif" {
		media = &tg.InputMediaUploadedPhoto{File: file}
		kind = "photo"
	} else {
		attrs := []tg.DocumentAttributeClass{&tg.DocumentAttributeFilename{FileName: req.name}}
		if req.shape.audio {
			track := &tg.DocumentAttributeAudio{Duration: req.shape.duration}
			if len(req.shape.waveform) > 0 {
				track.Waveform = req.shape.waveform
			}
			if title := strings.TrimSuffix(req.name, filepath.Ext(req.name)); title != "" {
				track.SetTitle(title)
			}
			attrs = append(attrs, track)
		}
		if req.shape.video {
			// Streaming and the real pixel size are what make Telegram treat the
			// file as a playable video instead of an animation.
			attrs = append(attrs, &tg.DocumentAttributeVideo{
				Duration:          float64(req.shape.duration),
				W:                 req.shape.width,
				H:                 req.shape.height,
				SupportsStreaming: true,
			})
		}
		media = &tg.InputMediaUploadedDocument{
			File: file, MimeType: req.mime, ForceFile: forcedFile, Attributes: attrs,
		}
	}
	if !canSend() {
		return store.Message{}, ErrUploadNotSubmitted
	}
	// The recipient may have been deleted while the bytes were uploading.
	if _, err := m.outgoingPeer(req.peer); err != nil {
		return store.Message{}, ErrUploadNotSubmitted
	}
	// All uploader workers have returned. The final RPC is still outstanding.
	if progress != nil && progress.acked == progress.total {
		progress.report(UploadProgress{Stage: "confirming", Acked: progress.acked, Total: progress.total})
	}
	randomID := m.beginStandInSend()
	defer m.endStandInSend(randomID)
	// The silent flag travels with the send through the struct, so a silent
	// file or audio send stays silent on this path too; the request itself is
	// built by the same helper a text send uses.
	sendReq := sendMediaRequest(req.target, media, req.caption, randomID, req.silent)
	res, err := req.client.API().MessagesSendMedia(ctx, sendReq)
	if err != nil {
		return store.Message{}, m.noteUploadWait(req.client, err)
	}
	if msg := m.messageForSendReply(res, randomID, req.peer); msg != nil {
		sm := m.cacheMessage(req.peer, msg)
		_ = m.st.TouchDialog(req.peer, msg.ID, int64(msg.Date), 0)
		return sm, nil
	}
	info := `{"name":` + strconv.Quote(req.name) + `,"mime":` + strconv.Quote(req.mime)
	if req.shape.audio {
		kind = "audio"
		if req.shape.duration > 0 {
			info += `,"duration":` + strconv.Itoa(req.shape.duration)
		}
	}
	if req.shape.video {
		kind = "video"
		if req.shape.duration > 0 {
			info += `,"duration":` + strconv.Itoa(req.shape.duration)
		}
		info += `,"w":` + strconv.Itoa(req.shape.width) + `,"h":` + strconv.Itoa(req.shape.height)
	}
	info += "}"
	return m.standInMessage(req.peer, randomID, req.caption, kind, info, 0), nil
}

// deleteRPC is the pair of calls a delete can make. Channels and supergroups
// are not messages.deleteMessages: that method takes ids alone and cannot reach
// a channel, so a channel delete sent through it comes back successful and
// deletes nothing. Naming both calls here is what makes the choice testable
// without a connection.
type deleteRPC interface {
	MessagesDeleteMessages(context.Context, *tg.MessagesDeleteMessagesRequest) (*tg.MessagesAffectedMessages, error)
	ChannelsDeleteMessages(context.Context, *tg.ChannelsDeleteMessagesRequest) (*tg.MessagesAffectedMessages, error)
}

// DeleteMessages removes messages. Revoke deletes them for everyone, otherwise
// only from this account's side. The cache follows Telegram, never the other
// way round: nothing is dropped locally unless the call that deletes it
// succeeded.
func (m *Manager) DeleteMessages(ctx context.Context, peerKey string, ids []int, revoke bool) error {
	m.mu.Lock()
	var api deleteRPC
	if m.client != nil {
		api = m.client.API()
	}
	m.mu.Unlock()
	return m.deleteMessages(ctx, api, peerKey, ids, revoke)
}

// partialDeleteError says what actually happened when the messages on this
// device were removed and the ones on Telegram were not. A plain failure leaves
// the reader unsure whether to try again; a plain success would claim the other
// side lost a message it did not.
func partialDeleteError(removedHere int, err error) error {
	if removedHere == 0 {
		return err
	}
	return fmt.Errorf("%d message(s) were removed from this device, but Telegram did not delete the rest: %w", removedHere, err)
}

// deleteMessages is DeleteMessages against a named client, so a test can see
// which call a chat actually makes.
func (m *Manager) deleteMessages(ctx context.Context, api deleteRPC, peerKey string, ids []int, revoke bool) error {
	if len(ids) == 0 {
		return nil
	}
	// A stand-in is this machine's own row, written before Telegram gave the
	// message an id. Its number is not one Telegram knows, so sending it in a
	// delete is a request Telegram refuses.
	//
	// "Delete for everyone" cannot be honoured for one, and it must not be
	// pretended: the message was delivered - that is what a stand-in means - so
	// removing the local row and reporting success would be a claim about the
	// recipient's copy that is not true. The caller is told, and nothing is
	// removed.
	if revoke {
		for _, id := range ids {
			if id >= synthBase {
				return ErrStandInDeleteForEveryone
			}
		}
	}
	// "Delete for me" is this machine's own row and nothing else, so a stand-in
	// is removed here, and only the ids Telegram knows are sent.
	var real, local []int
	for _, id := range ids {
		if id >= synthBase {
			local = append(local, id)
		} else {
			real = append(real, id)
		}
	}
	for _, id := range local {
		if err := m.removeStandInHere(peerKey, id); err != nil {
			return err
		}
	}
	if len(real) == 0 {
		if len(local) > 0 {
			m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": peerKey, "ids": local}})
		}
		return nil
	}
	ids = real
	if api == nil {
		return partialDeleteError(len(local), errors.New("not connected to Telegram yet, try again in a moment"))
	}
	ip, err := m.inputPeer(peerKey)
	if err != nil {
		return err
	}
	if ch, isChannel := ip.(*tg.InputPeerChannel); isChannel {
		// A supergroup is a channel to Telegram, so both take this branch.
		//
		// Telegram has no "delete for me" in a channel: channels.deleteMessages
		// always deletes for everyone. Asking for one person's copy is therefore
		// a local hide, which is what Telegram's own clients do, and it is the
		// only case here that does not talk to the server at all.
		if revoke {
			if _, err := api.ChannelsDeleteMessages(ctx, &tg.ChannelsDeleteMessagesRequest{
				Channel: &tg.InputChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash},
				ID:      ids,
			}); err != nil {
				return partialDeleteError(len(local), humanError(err))
			}
		}
	} else if _, err := api.MessagesDeleteMessages(ctx, &tg.MessagesDeleteMessagesRequest{
		Revoke: revoke,
		ID:     ids,
	}); err != nil {
		return partialDeleteError(len(local), humanError(err))
	}
	for _, id := range ids {
		if err := m.st.DeleteMessage(peerKey, id); err != nil {
			return err
		}
	}
	m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": peerKey, "ids": append(ids, local...)}})
	return nil
}

// onUserStatus keeps track of whether someone is online.
func (m *Manager) onUserStatus(ctx context.Context, e tg.Entities, u *tg.UpdateUserStatus) error {
	key := fmt.Sprintf("user:%d", u.UserID)
	status, at := "unknown", int64(0)
	switch v := u.Status.(type) {
	case *tg.UserStatusOnline:
		status, at = "online", int64(v.Expires)
	case *tg.UserStatusOffline:
		status, at = "offline", int64(v.WasOnline)
	case *tg.UserStatusRecently:
		status = "recently"
	case *tg.UserStatusLastWeek:
		status = "last_week"
	case *tg.UserStatusLastMonth:
		status = "last_month"
	}
	if err := m.st.SetPeerStatus(key, status, at); err != nil {
		return nil
	}
	m.hub.Publish(Event{Type: "status", Data: map[string]any{"peer_key": key, "status": status, "status_at": at}})
	return nil
}

// SendTyping tells the chat that you are typing.
func (m *Manager) SendTyping(ctx context.Context, peerKey string) error {
	// Ghost mode: no typing action goes out at all. This returns before
	// anything touches the network.
	if m.Ghost().HideTyping {
		return nil
	}
	// The peer is in the cache whether or not there is a connection, so this
	// used to reach the nil client and panic. Refused here instead, with the
	// same sentence every other send uses.
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	ip, err := m.resolveInputPeer(peerKey, true)
	if err != nil {
		return err
	}
	_, err = m.client.API().MessagesSetTyping(ctx, &tg.MessagesSetTypingRequest{
		Peer:   ip,
		Action: &tg.SendMessageTypingAction{},
	})
	return err
}

// onUserTyping reports that someone is typing in a private chat.
func (m *Manager) onUserTyping(ctx context.Context, e tg.Entities, u *tg.UpdateUserTyping) error {
	action := "typing"
	switch u.Action.(type) {
	case *tg.SendMessageTypingAction:
		action = "typing"
	case *tg.SendMessageCancelAction:
		action = "cancel"
	case *tg.SendMessageRecordAudioAction:
		action = "recording"
	case *tg.SendMessageUploadPhotoAction, *tg.SendMessageUploadDocumentAction, *tg.SendMessageUploadVideoAction:
		action = "uploading"
	case *tg.SendMessageChooseStickerAction:
		action = "sticker"
	}
	m.hub.Publish(Event{Type: "typing", Data: map[string]any{
		"user_key": fmt.Sprintf("user:%d", u.UserID),
		"action":   action,
	}})
	return nil
}

var ErrReadOffline = errors.New("not connected to Telegram yet, try again in a moment")

// MarkRead reports the chat as read up to maxID. A receipt belongs to the
// account and message the page actually displayed, not the latest dialog.
func (m *Manager) MarkRead(ctx context.Context, peerKey string, maxID int) error {
	client, current := m.linkReadSession(ctx)
	var api readHistoryRPC
	if client != nil {
		api = client.API()
	}
	return m.markRead(ctx, api, current, peerKey, maxID)
}

func (m *Manager) markRead(ctx context.Context, api readHistoryRPC, current func() bool, peerKey string, maxID int) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if maxID <= 0 || maxID > 1<<31-1 {
		return errors.New("invalid Telegram read marker")
	}
	// Local-only reads never require a connection or make a Telegram call.
	if !m.Ghost().HideRead {
		if api == nil || !current() {
			return ErrReadOffline
		}
		peer, err := m.messagePeer(peerKey)
		if err != nil {
			return err
		}
		if !current() {
			return ErrReadOffline
		}
		if err := readDialogHistory(ctx, api, peer, maxID); err != nil {
			return err
		}
		if !current() {
			return ErrReadOffline
		}
	}
	cleared, err := m.st.ConfirmReadThrough(ctx, peerKey, maxID)
	if err != nil {
		return err
	}
	if cleared && m.hub != nil {
		m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": peerKey, "read_through": maxID, "read_inbox": maxID, "unread": 0, "unread_mark": false}})
	}
	return nil
}

// PartialMarkRead records how far the reader has looked while walking an
// unread chat from its first unseen message. It keeps two things apart:
//
//   - Provisional viewport progress (read_provisional) is local only and never
//     changes the unread count, the manual unread mark or the confirmed cursor.
//     The cache can be incomplete, so cached rows are not evidence of what
//     Telegram still counts as unread.
//   - Telegram's own read (messages.readHistory / channels.readHistory) is the
//     authoritative evidence. Its updateReadHistoryInbox reply carries the
//     remaining count and advances the cursor through the normal update
//     handler, which publishes the confirmed dialog_meta.
//
// Ghost mode's hidden read stays local-only and sends Telegram nothing.
func (m *Manager) PartialMarkRead(ctx context.Context, peerKey string, maxID int) error {
	if maxID <= 0 || maxID > 1<<31-1 {
		return errors.New("invalid Telegram read marker")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	client, current := m.linkReadSession(ctx)
	var api readHistoryRPC
	if client != nil {
		api = client.API()
	}
	return m.partialMarkRead(ctx, api, current, peerKey, maxID)
}

func (m *Manager) partialMarkRead(ctx context.Context, api readHistoryRPC, current func() bool, peerKey string, maxID int) error {
	// Validate the boundary against the cached chat before telling Telegram
	// anything: a boundary at or past the newest message is a whole-chat read
	// (ConfirmReadThrough's job), and a stale or unknown boundary must not
	// make Telegram mark more as read than the reader actually saw.
	readInbox, provisional, top, found, err := m.st.DialogReadCursors(ctx, peerKey)
	if err != nil {
		return err
	}
	if !found || maxID <= readInbox || maxID <= provisional || top <= 0 || top > 2147483647 || maxID >= top {
		return nil
	}
	if !m.Ghost().HideRead {
		if api == nil || !current() {
			return ErrReadOffline
		}
		peer, err := m.messagePeer(peerKey)
		if err != nil {
			return err
		}
		if !current() {
			return ErrReadOffline
		}
		if err := readDialogHistory(ctx, api, peer, maxID); err != nil {
			return humanError(err)
		}
		if !current() {
			return ErrReadOffline
		}
	}
	changed, provisional, err := m.st.ProvisionalReadThrough(ctx, peerKey, maxID)
	if err != nil || !changed {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{
			"peer_key": peerKey, "read_provisional": provisional, "provisional_read": true,
		}})
	}
	return nil
}

// mediaDownloader is the downloader MediaFile uses: the manager's own when a
// test supplied one, otherwise the connected client's.
func (m *Manager) mediaDownloader() (func(tg.InputFileLocationClass) (*downloader.Builder, error), error) {
	if m.downloadMedia != nil {
		return m.downloadMedia, nil
	}
	client := m.connectedClient()
	if client == nil {
		return nil, errors.New("Telegram is not connected yet")
	}
	return func(loc tg.InputFileLocationClass) (*downloader.Builder, error) {
		return client.Download(loc), nil
	}, nil
}

// MediaFile makes sure one attachment is on disk and returns its path and mime.
func (m *Manager) MediaFile(ctx context.Context, peerKey string, msgID int, thumb bool) (string, string, error) {
	return m.mediaFileRevision(ctx, peerKey, msgID, thumb, "", false)
}

// MediaFileAuto is MediaFile for media the page fetches on its own while
// drawing, rather than because somebody clicked. The auto-download rules are
// asked inside the fetch, so a rule changed between the decision to draw and
// the request is honoured.
//
// A request without this is never refused: a click is a person asking for that
// file, and the rules govern what arrives unasked.
func (m *Manager) MediaFileAuto(ctx context.Context, peerKey string, msgID int, thumb bool, expected string) (string, string, error) {
	return m.mediaFileRevision(ctx, peerKey, msgID, thumb, expected, true)
}

// ErrAutoDownloadRefused means the rules say this media waits for a click. It
// is answered before anything is fetched, so nothing is spent on a file the
// person did not ask for.
var ErrAutoDownloadRefused = errors.New("this media waits for a click: the auto-download rules do not fetch it")

var errPhotoChanged = errors.New("This photo changed. Reopen the message to see the latest photo.")

// MediaFileRevision requires the renderer's picture to still be that message's
// photo. Callers without a revision get the current media as before.
func (m *Manager) MediaFileRevision(ctx context.Context, peerKey string, msgID int, thumb bool, expected string) (string, string, error) {
	return m.mediaFileRevision(ctx, peerKey, msgID, thumb, expected, false)
}

// mediaFileRevision is the body of both: auto says whether this request is one
// nobody asked for.
func (m *Manager) mediaFileRevision(ctx context.Context, peerKey string, msgID int, thumb bool, expected string, auto bool) (string, string, error) {
	// Direct callers also hold a lease while writing. Clear uses TryLock,
	// so a caller already holding a read lease can enter here safely.
	defer m.AcquireMedia()()
	if err := safePeerKey(peerKey); err != nil {
		return "", "", err
	}
	msg, err := m.st.GetMessage(peerKey, msgID)
	if err != nil {
		return "", "", fmt.Errorf("message not cached")
	}
	if expected != "" && expected != msg.PhotoRevision {
		return "", "", errPhotoChanged
	}
	if msg.MediaJSON == "" {
		return "", "", fmt.Errorf("message has no media")
	}
	var info MediaInfo
	if err := json.Unmarshal([]byte(msg.MediaJSON), &info); err != nil {
		return "", "", err
	}
	cacheID := fmt.Sprintf("%s:%d:full", peerKey, msgID)
	if thumb {
		cacheID = fmt.Sprintf("%s:%d:thumb", peerKey, msgID)
	}
	tag := cacheTag(thumb)
	// Only a photo that knows its own revision gets a revisioned key. A row
	// cached before the revision existed has none, and keeps the key and the
	// download it has always had rather than failing to render at all.
	if msg.MediaKind == "photo" && msg.PhotoRevision != "" {
		cacheID += ":" + msg.PhotoRevision
		tag += "_" + msg.PhotoRevision
	}
	if path, ok := m.st.MediaPath(cacheID); ok {
		if _, err := os.Stat(path); err == nil {
			return path, mimeFor(info, path, thumb), nil
		}
	}

	// The rules are asked here, after the cache and before anything is fetched:
	// a file already on disk is handed back whatever the rules say, because no
	// bytes are spent on it, and nothing is fetched for a file they refuse.
	// Thumbnails are never refused: a chat with no pictures is not what these
	// rules are for, and a card needs its preview to be a card.
	if auto && !thumb {
		// Every automatic fetch is asked about, including the kinds no rule
		// names: an empty kind answers false in Allows, so a media type the
		// panel does not know stays click-to-fetch instead of slipping past the
		// gate as the one unbounded case.
		if !m.AutoDownload().Allows(autoDownloadKind(msg.MediaKind), info.Size) {
			return "", "", ErrAutoDownloadRefused
		}
	}

	loc, err := fileLocation(info, thumb)
	if err != nil {
		return "", "", err
	}
	client := m.connectedClient()
	build, err := m.mediaDownloader()
	if err != nil {
		return "", "", err
	}
	dir := filepath.Join(m.dir, "media")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	// The file name is a hash of the peer key rather than the key itself: it
	// keeps two chats' files apart without a key choosing any part of a path.
	// Clearing a chat still works from the media row's id, not from the name.
	sum := sha256.Sum256([]byte(peerKey))
	path, err := containedIn(dir, filepath.Join(dir, fmt.Sprintf("%x_%d_%s%s", sum[:16], msgID, tag, extFor(info))))
	if err != nil {
		return "", "", err
	}
	started, generation := time.Now(), m.SupportGeneration()
	if msg.PhotoRevision != "" {
		err = m.writePhotoRevision(ctx, msg, loc, build, dir, path)
	} else if thumb && recoverableVideoPreview(msg, info) {
		err = m.downloadVideoPreview(ctx, client, build, msg, info, path)
	} else {
		var builder *downloader.Builder
		if builder, err = build(loc); err == nil {
			_, err = builder.ToPath(ctx, path)
		}
	}
	if thumb {
		m.RecordSupport(generation, diag.SupportThumbnail, peerKey, info.Size, time.Since(started), err)
	}
	if err != nil {
		// A thumbnail that fails is what a chat full of blank cards looks like
		// from the outside, so the facts that tell "the reference expired" from
		// "the connection went away" are kept until a thumbnail works again.
		if thumb {
			diag.Fail(diag.Failure{
				Op:        diag.OpThumbnail,
				Peer:      peerKey,
				Size:      info.Size,
				Mime:      info.Mime,
				RequestID: fmt.Sprintf("thumb-%s-%d", peerKey, msgID),
				Err:       err.Error(),
			})
			diag.Errorf("thumbnail", peerKey, "message %d: %v", msgID, err)
		}
		return "", "", err
	}
	if thumb {
		diag.Clear(diag.OpThumbnail)
	}
	st, err := os.Stat(path)
	var size int64
	if err == nil {
		size = st.Size()
	}
	mime := mimeFor(info, path, thumb)
	_ = m.st.SetMediaPath(cacheID, path, mime, size)
	m.mediaAdded.Add(size)
	return path, mime, nil
}

// ErrNoProfilePhoto distinguishes peers without a photo from a temporary
// failure that the window may retry.
var ErrNoProfilePhoto = errors.New("no profile photo")

// AvatarFile makes sure a peer's complete profile photo is on disk.
func (m *Manager) AvatarFile(ctx context.Context, peerKey string, big bool) (string, error) {
	p, err := m.st.GetPeer(peerKey)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (p.Deleted || p.PhotoID == 0)) {
		return "", ErrNoProfilePhoto
	}
	if err != nil {
		return "", err
	}
	// Old builds wrote directly to the final path and could leave a partial
	// photo on disk. Refill a separate cache using complete-file publication.
	dir := filepath.Join(m.dir, "avatars", "complete")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	size := "small"
	if big {
		size = "big"
	}
	path := filepath.Join(dir, fmt.Sprintf("%d_%d_%s.jpg", p.PhotoDC, p.PhotoID, size))
	if st, serr := os.Stat(path); serr == nil && st.Size() > 0 {
		return path, nil
	}
	m.mu.Lock()
	client := m.client
	m.mu.Unlock()
	if client == nil {
		return "", errors.New("Telegram is not connected yet")
	}
	var ip tg.InputPeerClass = &tg.InputPeerSelf{}
	if !p.Self {
		ip, err = m.inputPeer(peerKey)
		if err != nil {
			return "", err
		}
	}
	// Telegram profile-photo locations do not use a file reference.
	loc := &tg.InputPeerPhotoFileLocation{Peer: ip, PhotoID: p.PhotoID, Big: big}
	err = writeCompleteAvatar(path, func(tmp string) error {
		_, err := client.Download(loc).ToPath(ctx, tmp)
		return err
	})
	if err != nil {
		return "", err
	}
	return path, nil
}

func writeCompleteAvatar(path string, download func(string) error) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".avatar-*.part")
	if err != nil {
		return err
	}
	tmp := file.Name()
	defer os.Remove(tmp)
	if err = file.Close(); err != nil {
		return err
	}
	if err = download(tmp); err != nil {
		return err
	}
	info, err := os.Stat(tmp)
	if err != nil {
		return err
	}
	if info.Size() == 0 {
		return errors.New("Telegram returned an empty profile photo")
	}
	if err = os.Rename(tmp, path); err != nil {
		// Another request for the same photo may have finished first.
		if complete, statErr := os.Stat(path); statErr == nil && complete.Size() > 0 {
			return nil
		}
	}
	return err
}

// ErrNoMediaThumbnail means Telegram did not advertise a usable preview.
// It is not a temporary download failure.
var ErrNoMediaThumbnail = errors.New("media has no downloadable thumbnail")

func fileLocation(info MediaInfo, thumb bool) (tg.InputFileLocationClass, error) {
	ref, err := base64.StdEncoding.DecodeString(info.FileRef)
	if err != nil {
		return nil, err
	}
	if info.PhotoID != 0 {
		size := info.ThumbType
		if thumb && info.PreviewType != "" {
			size = info.PreviewType
		}
		if size == "" {
			return nil, ErrNoMediaThumbnail
		}
		return &tg.InputPhotoFileLocation{ID: info.PhotoID, AccessHash: info.AccessHash, FileReference: ref, ThumbSize: size}, nil
	}
	if info.DocID == 0 {
		return nil, fmt.Errorf("media cannot be downloaded")
	}
	// A picture sent as a file still uses the document constructor. Without
	// a separate preview, the original is itself an image. For other
	// documents, do not download the whole file just to paint a thumbnail.
	size := ""
	if thumb {
		size = info.ThumbType
		if size == "" && info.Kind != "photo" {
			return nil, ErrNoMediaThumbnail
		}
	}
	return &tg.InputDocumentFileLocation{ID: info.DocID, AccessHash: info.AccessHash, FileReference: ref, ThumbSize: size}, nil
}

func cacheTag(thumb bool) string {
	if thumb {
		return "t"
	}
	return "f"
}

func extFor(info MediaInfo) string {
	if info.PhotoID != 0 {
		return ".jpg"
	}
	if info.Name != "" {
		if i := strings.LastIndex(info.Name, "."); i >= 0 && len(info.Name)-i <= 6 {
			return info.Name[i:]
		}
	}
	switch info.Mime {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "video/mp4":
		return ".mp4"
	case "application/x-tgsticker":
		return ".tgs"
	case "video/webm":
		return ".webm"
	case "audio/ogg":
		return ".ogg"
	case "audio/mpeg":
		return ".mp3"
	case "application/pdf":
		return ".pdf"
	}
	return ".bin"
}

func mimeFor(info MediaInfo, path string, thumb bool) string {
	if info.PhotoID != 0 {
		return "image/jpeg"
	}
	if (thumb && info.ThumbType != "") || (info.Kind == "photo" && !strings.HasPrefix(info.Mime, "image/")) {
		// A document thumbnail can be JPEG even when the original is an MP4
		// or PNG. Give the native data URL the format of the actual preview.
		if f, err := os.Open(path); err == nil {
			defer f.Close()
			var prefix [512]byte
			n, _ := f.Read(prefix[:])
			if detected := http.DetectContentType(prefix[:n]); strings.HasPrefix(detected, "image/") {
				return detected
			}
		}
	}
	if info.Mime != "" {
		return info.Mime
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".mp4":
		return "video/mp4"
	case ".ogg":
		return "audio/ogg"
	}
	return "application/octet-stream"
}

// entitiesToSlices flattens the update entity maps into the slices the cache
// takes. Channels arrive separately from basic chats.
func entitiesToSlices(e tg.Entities) ([]tg.UserClass, []tg.ChatClass) {
	users := make([]tg.UserClass, 0, len(e.Users))
	for _, u := range e.Users {
		users = append(users, u)
	}
	chats := make([]tg.ChatClass, 0, len(e.Chats)+len(e.Channels))
	for _, c := range e.Chats {
		chats = append(chats, c)
	}
	for _, c := range e.Channels {
		chats = append(chats, c)
	}
	return users, chats
}

// onAnyNewMessage takes a message from any kind of chat: private, group or
// channel.
func (m *Manager) onAnyNewMessage(ctx context.Context, e tg.Entities, mc tg.MessageClass) error {
	if svc, ok := mc.(*tg.MessageService); ok && svc != nil {
		key, ok := PeerKey(svc.PeerID)
		if !ok {
			return nil
		}
		users, chats := entitiesToSlices(e)
		m.absorbEntities(users, chats)
		sm := serviceForCache(key, svc)
		change, err := m.st.InsertServiceMessage(sm)
		if err != nil {
			// Every other write in this function reports its failure; a silent
			// one here loses a service message with nothing said anywhere.
			return fmt.Errorf("service message %d in %s: %w", svc.ID, key, err)
		}
		switch change {
		case store.ServiceUnchanged:
			return nil
		case store.ServiceHidden:
			m.publishHiddenService(sm)
			return nil
		}
		// Publish the cache's accepted copy, not a partial call update that the
		// writer rejected or a service row colliding with an ordinary message.
		saved, err := m.st.GetMessage(key, svc.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil // a concurrent local removal already took effect
		}
		if err != nil {
			return err
		}
		if saved.MediaKind != "service" || saved.Deleted {
			return nil
		}
		event := "service_updated"
		if change == store.ServiceInserted {
			event = "service_added"
			_ = m.st.TouchDialog(key, saved.MsgID, saved.TS, 0)
		}
		// Service arrivals stay in-app: the native shell need not ask for
		// attention for a service action that might later prove to be timed.
		// Enrichment quietly updates the same card, not its edit timestamp.
		m.hub.Publish(Event{Type: event, Data: map[string]any{"peer_key": key, "message": saved}})
		return nil
	}
	msg, ok := mc.(*tg.Message)
	if !ok {
		return nil
	}
	key, ok := PeerKey(msg.PeerID)
	if !ok {
		return nil
	}
	users, chats := entitiesToSlices(e)
	m.absorbEntities(users, chats)
	// If this is the real copy of a message we already put on screen, drop the
	// local stand-in first so the chat does not show both.
	if msg.Out {
		gone, dropped, err := m.matchStandIn(key, msg.Message, int64(msg.Date), msg.ID)
		if err != nil {
			// Let the update be delivered again rather than choose between
			// putting a deleted message back and throwing a real one away.
			return err
		}
		if gone != 0 {
			m.hub.Publish(Event{Type: "message_gone", Data: map[string]any{"peer_key": key, "msg_id": gone}})
		}
		if dropped {
			// The reader removed this message here before Telegram's copy
			// arrived. Storing the copy would put back what they deleted, so it
			// is dropped and nothing is published - unless keeping deleted
			// messages is on. Then the copy is the only place this message's own
			// id, text and media can still live: the stand-in row is gone. It is
			// stored and marked deleted instead, which is the row the delete path
			// keeps, arriving by the other door. The removal is spent only once
			// that write has committed, so a failure here leaves nothing on screen
			// and the copy that is delivered again reaches this branch rather than
			// landing as an ordinary message.
			if !m.Keep().KeepDeleted {
				if err := m.finishStandInDrop(key, msg.ID); err != nil {
					return err
				}
				return nil
			}
			sm := m.messageForCache(key, msg)
			sm.Deleted = true
			sm.DeletedAt = time.Now().Unix()
			removed, err := m.st.UpsertMessageWithRemoval(sm)
			if err != nil {
				return err
			}
			if err := m.finishStandInDrop(key, msg.ID); err != nil {
				return err
			}
			if removed {
				// A timed or auto-deleting message is never kept, and the store
				// removed the row rather than marking it. Nothing to draw.
				return nil
			}
			row, err := m.st.GetMessage(key, msg.ID)
			if err != nil {
				return err
			}
			received := time.Now()
			m.hub.Publish(Event{Type: "message", Data: map[string]any{
				"peer_key":    key,
				"message":     row,
				"received_at": received.UnixMilli(),
				"lag_ms":      received.UnixMilli() - int64(msg.Date)*1000,
			}})
			return nil
		}
	}
	sm := m.cacheMessage(key, msg)
	inc := 0
	mention := 0
	if !msg.Out {
		inc = 1
		// Telegram sets this flag when the message mentions the reader. The @
		// count otherwise arrives only with a whole dialog snapshot, so without
		// this a mention landing in an open app stays unmarked.
		if msg.Mentioned {
			mention = 1
		}
	}
	_ = m.st.TouchDialogMention(key, msg.ID, int64(msg.Date), inc, mention)
	// The message carries the time Telegram stamped it with; this is when the
	// process saw the update. Published together so a delay can be attributed to
	// a side instead of guessed at: a large lag_ms means the update reached us
	// late, and a large gap between received_at and the page drawing it means the
	// delay was here or in the pipe between the core and the window.
	received := time.Now()
	m.hub.Publish(Event{Type: "message", Data: map[string]any{
		"peer_key":    key,
		"message":     sm,
		"received_at": received.UnixMilli(),
		"lag_ms":      received.UnixMilli() - int64(msg.Date)*1000,
	}})
	return nil
}

// onWebPage resolves a link preview that was still being generated when the
// message arrived.
//
// Telegram sends the finished webpage on its own: the update carries the page and
// nothing else - no peer and no message id - so the address is the only thing that
// ties it to the messages waiting for it. Without this the card sits on its
// loading state forever, because the preview it was promised never arrives
// through any other door.
func (m *Manager) onWebPage(ctx context.Context, e tg.Entities, update *tg.UpdateWebPage) error {
	if update == nil {
		return nil
	}
	page, ok := update.Webpage.(*tg.WebPage)
	if !ok || page == nil || page.URL == "" {
		return nil
	}
	waiting, err := m.st.PendingPageMessages(page.URL)
	if err != nil || len(waiting) == 0 {
		return err
	}
	users, chats := entitiesToSlices(e)
	m.absorbEntities(users, chats)
	// The same fields an incoming preview fills: what the card draws and the
	// address it links to. The picture is the card's own half.
	resolved, err := json.Marshal(MediaInfo{Kind: "page", Name: page.Title, Mime: page.SiteName, URL: page.URL})
	if err != nil {
		return err
	}
	for _, pending := range waiting {
		_, applied, err := m.st.UpdateMessagePage(pending.PeerKey, pending.MsgID, func(string) (string, error) {
			return string(resolved), nil
		})
		if err != nil {
			return err
		}
		if !applied {
			// Deleted, or its media changed, between the read and the write.
			continue
		}
		saved, err := m.st.GetMessage(pending.PeerKey, pending.MsgID)
		if err != nil {
			continue
		}
		m.hub.Publish(Event{Type: "message", Data: map[string]any{
			"peer_key": pending.PeerKey,
			"message":  saved,
			"edited":   true,
		}})
	}
	return nil
}

func (m *Manager) onAnyEditMessage(ctx context.Context, e tg.Entities, mc tg.MessageClass) error {
	msg, ok := mc.(*tg.Message)
	if !ok {
		return nil
	}
	key, ok := PeerKey(msg.PeerID)
	if !ok {
		return nil
	}
	// An edit replaces the text on the row, and the store records the wording it
	// replaced in the same write - only when that write is the one that wins, so
	// a stale revision records nothing. There is nothing to do here.
	sm := m.messageForCache(key, msg)
	removed, writeErr := m.st.UpsertMessageWithRemoval(sm)
	if writeErr != nil {
		return writeErr
	}
	if removed {
		m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": key, "ids": []int{msg.ID}}})
		return nil
	}
	// The copy that came off the wire knows nothing about the versions before
	// this one; the row does, because the append above just put them there.
	// Publishing the wire copy would take the list away from a bubble that has
	// been showing it, so what is published is what was stored.
	if stored, err := m.st.GetMessage(key, msg.ID); err == nil {
		sm = stored
	}
	m.hub.Publish(Event{Type: "message", Data: map[string]any{
		"peer_key":    key,
		"message":     m.withForwardTitle(sm),
		"edited":      true,
		"received_at": time.Now().UnixMilli(),
	}})
	return nil
}

// onReadOutbox fires when the other side reads your messages.
func (m *Manager) onAnyReadOutbox(ctx context.Context, e tg.Entities, r tg.AnyRead) error {
	key, ok := PeerKey(r.Peer)
	if !ok {
		return nil
	}
	if err := m.st.SetReadOutbox(key, r.MaxID); err != nil {
		return nil
	}
	m.hub.Publish(Event{Type: "read", Data: map[string]any{"peer_key": key, "max_id": r.MaxID}})
	return nil
}

// onChannelMessageViews records a channel post's refreshed view counter.
// Telegram only sends the new count, so it is written to the cached row and
// published as its own event: the open chat repaints just the counter instead
// of replacing the bubble, which would interrupt a playing video.
func (m *Manager) onChannelMessageViews(_ context.Context, _ tg.Entities, u *tg.UpdateChannelMessageViews) error {
	if u == nil || u.ID <= 0 || u.Views < 0 {
		return nil
	}
	key := fmt.Sprintf("channel:%d", u.ChannelID)
	changed, err := m.st.SetMessageViews(key, u.ID, u.Views)
	if err != nil {
		return err
	}
	if !changed {
		// The row is not cached, is in another chat, or already knew a counter
		// at least this high. None of those is an error.
		return nil
	}
	m.hub.Publish(Event{Type: "message_views", Data: map[string]any{
		"peer_key": key, "msg_id": u.ID, "views": u.Views,
	}})
	return nil
}

// onAnyTyping reports typing in any kind of chat, naming the chat and who is
// typing in it.
func (m *Manager) onAnyTyping(ctx context.Context, e tg.Entities, t tg.AnyTyping) error {
	action := "typing"
	switch t.Action.(type) {
	case *tg.SendMessageTypingAction:
		action = "typing"
	case *tg.SendMessageCancelAction:
		action = "cancel"
	case *tg.SendMessageRecordAudioAction:
		action = "recording"
	case *tg.SendMessageUploadPhotoAction, *tg.SendMessageUploadDocumentAction, *tg.SendMessageUploadVideoAction:
		action = "uploading"
	case *tg.SendMessageChooseStickerAction:
		action = "sticker"
	}
	fromKey, _ := PeerKey(t.From)
	peerKey, _ := PeerKey(t.Peer)
	m.hub.Publish(Event{Type: "typing", Data: map[string]any{
		"user_key": fromKey,
		"peer_key": peerKey,
		"action":   action,
	}})
	return nil
}

func (m *Manager) onAnyDeleteMessages(ctx context.Context, e tg.Entities, channelID int64, ids []int) error {
	// Channel/supergroup deletes name their channel. Private chats and basic
	// groups share a separate account-wide message ID sequence.
	peerKey := ""
	if channelID != 0 {
		peerKey = fmt.Sprintf("channel:%d", channelID)
	}
	keep := m.Keep().KeepDeleted
	if !keep && peerKey == "" {
		// Batch the removal, including search entries, without any per-ID peer lookup.
		if err := m.st.DeleteCommonMessages(ids); err != nil {
			return err
		}
		if len(ids) > 0 {
			m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": "", "ids": ids}})
		}
		return nil
	}
	kept := map[string][]int{}
	gone := map[string][]int{}
	var unresolved []int
	note := func(into map[string][]int, key string, id int) { into[key] = append(into[key], id) }
	for _, id := range ids {
		key := peerKey
		if key == "" {
			// Resolve the common-sequence row and keep/retire decision atomically
			// with quote-source writes, including the no-cached-row case.
			resolved, retained, ambiguous, err := m.st.MarkCommonDeleted(id, time.Now().Unix())
			if ambiguous {
				continue // Never guess between two cached common peers.
			}
			if resolved == "" {
				unresolved = append(unresolved, id)
				continue
			}
			if err != nil {
				continue
			}
			if retained {
				note(kept, resolved, id)
			} else {
				note(gone, resolved, id)
			}
			continue
		}
		if !keep {
			_ = m.st.DeleteMessage(key, id)
			note(gone, key, id)
			continue
		}
		ok, err := m.st.MarkDeleted(key, id, time.Now().Unix())
		if err != nil {
			continue
		}
		if ok {
			note(kept, key, id)
			continue
		}
		// Not kept: either there was no row, or it was self-destructing and the
		// store removed it. Either way the interface must drop it.
		note(gone, key, id)
	}
	for key, list := range kept {
		m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": key, "ids": list, "kept": true}})
	}
	for key, list := range gone {
		m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": key, "ids": list}})
	}
	if len(unresolved) > 0 {
		// Without a named peer the UI removes the id from whichever
		// common-sequence chat is open. Every id here is one where that is the
		// truth: no cached row holds it, or the lookup that would have said so
		// failed. The ambiguous ids never reach this list.
		m.hub.Publish(Event{Type: "delete", Data: map[string]any{"peer_key": "", "ids": unresolved}})
	}
	return nil
}

// Now is used by the UI for relative timestamps.
func Now() time.Time { return time.Now() }

// Only inline, bounded Telegram data belongs here. A downloadable thumbnail
// may precede or follow these constructors in the same list.
func (info *MediaInfo) embeddedPreview(size tg.PhotoSizeClass) {
	switch t := size.(type) {
	case *tg.PhotoStrippedSize:
		if t != nil && len(t.Bytes) > 3 && len(t.Bytes) <= 4096 && t.Bytes[1] != 0 && t.Bytes[2] != 0 {
			if jpeg, err := thumbnail.Expand(t.Bytes); err == nil {
				info.MiniThumb = jpeg
			}
		}
	case *tg.PhotoPathSize:
		if t != nil && len(t.Bytes) > 0 && len(t.Bytes) <= 4096 {
			info.Outline = string(thumbnail.DecodePath(t.Bytes))
		}
	}
}

// withPhotoFields fills what a thumbnail fetch needs from a Telegram photo. A
// link preview's picture travels exactly the way a photo message's does, so
// /api/media-b64 and fileLocation already know what to do with these fields
// without a second path for previews.
func withPhotoFields(info MediaInfo, ph *tg.Photo) MediaInfo {
	if ph == nil {
		return info
	}
	info.PhotoID = ph.ID
	info.AccessHash = ph.AccessHash
	info.FileRef = base64.StdEncoding.EncodeToString(ph.FileReference)
	info.DC = ph.DCID
	previewArea := 0
	for _, size := range ph.Sizes {
		info.embeddedPreview(size)
		kind, w, h, bytes := downloadedPhotoSize(size)
		if kind == "" {
			continue
		}
		if w*h > info.W*info.H {
			info.W, info.H, info.ThumbType, info.Size = w, h, kind, bytes
		}
		if w <= 320 && h <= 320 && w*h > previewArea {
			info.PreviewType, previewArea = kind, w*h
		}
	}
	return info
}

// protectionFromTelegram turns Telegram's own flag into the stored state. It is
// the only place that decides what a message-level answer means, so the meaning
// cannot drift between the paths that read it.
func protectionFromTelegram(noforwards bool) store.Protection {
	if noforwards {
		return store.ProtectionProtected
	}
	return store.ProtectionAllowed
}
