package tg

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func peerOrEmpty(p store.Peer, err error) store.Peer {
	if err != nil {
		return store.Peer{}
	}
	return p
}

// A peer action changes the user's relationship with a person in Telegram
// (block, unblock, report, add to contacts). Each one is a real server call;
// nothing is applied optimistically. After the call the profile is re-read so
// the state shown is Telegram's own, and the cached peer's contact flag follows
// only the confirmed answer.

var (
	ErrPeerActionOffline     = errors.New("Connect to Telegram before changing this profile.")
	ErrPeerActionUnconfirmed = errors.New("Telegram did not confirm the change; reopen the profile to check.")
	ErrPeerActionInvalid     = errors.New("That action is not available for this chat.")
)

// Report reasons a person can choose in the profile dialog. The strings are
// the wire values the server route accepts; the interface owns the labels.
var reportReasons = map[string]tg.ReportReasonClass{
	"spam":        &tg.InputReportReasonSpam{},
	"violence":    &tg.InputReportReasonViolence{},
	"pornography": &tg.InputReportReasonPornography{},
	"childabuse":  &tg.InputReportReasonChildAbuse{},
	"copyright":   &tg.InputReportReasonCopyright{},
	"fake":        &tg.InputReportReasonFake{},
	"drugs":       &tg.InputReportReasonIllegalDrugs{},
	"personal":    &tg.InputReportReasonPersonalDetails{},
	"other":       &tg.InputReportReasonOther{},
}

type peerActionRPC interface {
	peerProfileRPC
	ContactsBlock(context.Context, *tg.ContactsBlockRequest) (bool, error)
	ContactsUnblock(context.Context, *tg.ContactsUnblockRequest) (bool, error)
	AccountReportPeer(context.Context, *tg.AccountReportPeerRequest) (bool, error)
	ContactsAddContact(context.Context, *tg.ContactsAddContactRequest) (tg.UpdatesClass, error)
}

// blockUserInput accepts only a real cached telegram user other than this
// account. A self chat or a group has no blocklist entry.
func (m *Manager) blockUserInput(key string, selfID int64) (int64, int64, error) {
	peer, err := m.st.GetPeer(key)
	if err != nil || peer.Kind != "user" || peer.Deleted || peer.Self || peer.ID <= 0 || peer.ID == selfID ||
		key != fmt.Sprintf("user:%d", peer.ID) {
		return 0, 0, ErrPeerActionInvalid
	}
	return peer.ID, peer.AccessHash, nil
}

// SetUserBlocked blocks or unblocks a user in Telegram. Blocking is only for
// private user chats; the server confirms it before anything is reported as
// done, and the confirmed state is read back from the full profile.
func (m *Manager) SetUserBlocked(ctx context.Context, key string, blocked bool) (PeerProfile, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return PeerProfile{}, ErrPeerActionOffline
	}
	return m.setUserBlocked(ctx, client.API(), current, key, blocked)
}

func (m *Manager) setUserBlocked(ctx context.Context, api peerActionRPC, current func() bool, key string, blocked bool) (PeerProfile, error) {
	m.mu.Lock()
	self := m.self
	m.mu.Unlock()
	if self == nil || !current() {
		return PeerProfile{}, ErrPeerActionOffline
	}
	id, access, err := m.blockUserInput(key, self.ID)
	if err != nil {
		return PeerProfile{}, err
	}
	user := &tg.InputPeerUser{UserID: id, AccessHash: access}
	if blocked {
		ok, err := api.ContactsBlock(ctx, &tg.ContactsBlockRequest{ID: user})
		if err != nil {
			return PeerProfile{}, humanError(err)
		}
		if !ok {
			return PeerProfile{}, ErrPeerActionUnconfirmed
		}
	} else {
		ok, err := api.ContactsUnblock(ctx, &tg.ContactsUnblockRequest{ID: user})
		if err != nil {
			return PeerProfile{}, humanError(err)
		}
		if !ok {
			return PeerProfile{}, ErrPeerActionUnconfirmed
		}
	}
	profile, ok := fetchPeerProfile(ctx, api, peerOrEmpty(m.st.GetPeer(key)), self.ID)
	if !current() || !ok || profile.Kind == "deleted" || profile.Blocked != blocked {
		return PeerProfile{}, ErrPeerActionUnconfirmed
	}
	return profile, nil
}

// ReportPeer sends one report about a user or channel for the chosen reason.
// Telegram accepts reports without a comment most of the time; an empty one is
// not sent as a field.
func (m *Manager) ReportPeer(ctx context.Context, key, reason, comment string) error {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return ErrPeerActionOffline
	}
	return m.reportPeer(ctx, client.API(), current, key, reason, comment)
}

func (m *Manager) reportPeer(ctx context.Context, api peerActionRPC, current func() bool, key, reason, comment string) error {
	why, ok := reportReasons[strings.ToLower(strings.TrimSpace(reason))]
	if !ok {
		return ErrPeerActionInvalid
	}
	peer, err := m.st.GetPeer(key)
	if err != nil || peer.ID <= 0 || key != fmt.Sprintf("%s:%d", peer.Kind, peer.ID) {
		return ErrPeerActionInvalid
	}
	ip, err := m.inputPeer(key)
	if err != nil {
		return ErrPeerActionInvalid
	}
	req := &tg.AccountReportPeerRequest{Peer: ip, Reason: why}
	if c := strings.TrimSpace(comment); c != "" {
		if r := []rune(c); len(r) > 1000 {
			c = string(r[:1000])
		}
		req.Message = c
	}
	reported, err := api.AccountReportPeer(ctx, req)
	if err != nil {
		return humanError(err)
	}
	if !current() || !reported {
		return ErrPeerActionUnconfirmed
	}
	return nil
}

// AddContact adds a cached user to the account's contacts with the name the
// person typed (first and last part). An empty name is refused: Telegram would
// store a contact with nothing to show.
func (m *Manager) AddContact(ctx context.Context, key, first, last string) (PeerProfile, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return PeerProfile{}, ErrPeerActionOffline
	}
	return m.addContact(ctx, client.API(), current, key, first, last)
}

func (m *Manager) addContact(ctx context.Context, api peerActionRPC, current func() bool, key, first, last string) (PeerProfile, error) {
	m.mu.Lock()
	self := m.self
	m.mu.Unlock()
	if self == nil || !current() {
		return PeerProfile{}, ErrPeerActionOffline
	}
	id, access, err := m.blockUserInput(key, self.ID)
	if err != nil {
		// Reuse the same user-only gate: the error name is about the user kind.
		return PeerProfile{}, ErrPeerActionInvalid
	}
	first, last = strings.TrimSpace(first), strings.TrimSpace(last)
	if first == "" && last == "" {
		return PeerProfile{}, errors.New("Enter a name for the contact.")
	}
	if len([]rune(first)) > 64 || len([]rune(last)) > 64 {
		return PeerProfile{}, errors.New("That contact name is too long.")
	}
	_, err = api.ContactsAddContact(ctx, &tg.ContactsAddContactRequest{
		ID: &tg.InputUser{UserID: id, AccessHash: access}, FirstName: first, LastName: last, Phone: "",
	})
	if err != nil {
		return PeerProfile{}, humanError(err)
	}
	if !current() {
		return PeerProfile{}, ErrPeerActionUnconfirmed
	}
	// Telegram's contacts.addContact has no boolean; read the profile back to
	// confirm the contact flag before reporting success.
	profile, ok := fetchPeerProfile(ctx, api, peerOrEmpty(m.st.GetPeer(key)), self.ID)
	if !current() || !ok || profile.Kind == "deleted" || !profile.Contact {
		return PeerProfile{}, ErrPeerActionUnconfirmed
	}
	return profile, nil
}
