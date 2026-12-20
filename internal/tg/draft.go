package tg

import (
	"context"
	"errors"
	"unicode/utf8"

	"github.com/gotd/td/tg"
)

// ErrDraftOffline means the draft could not be sent because Telegram is not
// connected. Drafts are best-effort: the caller keeps the local copy either way.
var ErrDraftOffline = errors.New("Telegram is not connected")

type draftRPC interface {
	MessagesSaveDraft(context.Context, *tg.MessagesSaveDraftRequest) (bool, error)
}

// SaveDraft stores the composer's text as this account's Telegram draft for the
// chat (messages.saveDraft), so another device sees what is being written.
// An empty text clears the server draft. It is the text only: Uno does not yet
// send a reply target with the draft. Telegram refusing a draft is not an error
// the reader needs to see mid-sentence; the local draft is already kept.
func (m *Manager) SaveDraft(ctx context.Context, peerKey, text string) error {
	if !utf8.ValidString(text) {
		return ErrMessageEmpty
	}
	if MessageTextUnits(text) > MaxMessageTextUnits {
		return ErrMessageTooLong
	}
	m.mu.Lock()
	client := m.client
	m.mu.Unlock()
	if client == nil {
		return ErrDraftOffline
	}
	return m.saveDraft(ctx, client.API(), peerKey, text)
}

// saveDraft is SaveDraft against a named client, so a test can check the request
// without a Telegram session.
func (m *Manager) saveDraft(ctx context.Context, api draftRPC, peerKey, text string) error {
	ip, err := m.inputPeer(peerKey)
	if err != nil {
		return err
	}
	if _, err := api.MessagesSaveDraft(ctx, &tg.MessagesSaveDraftRequest{Peer: ip, Message: text}); err != nil {
		return humanError(err)
	}
	return nil
}
