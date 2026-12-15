package tg

import (
	"context"
	"errors"
	"strconv"

	"github.com/gotd/td/tg"
)

var (
	ErrPrivacyNotConnected   = errors.New("sign in to Telegram to use account privacy settings")
	ErrPrivacyAccountChanged = errors.New("the active account changed; reopen Settings")
)

type ReadTimePrivacy struct {
	AccountID string `json:"account_id"`
	Hide      bool   `json:"hide_read_time"`
}

type globalPrivacyAPI interface {
	AccountGetGlobalPrivacySettings(context.Context) (*tg.GlobalPrivacySettings, error)
	AccountSetGlobalPrivacySettings(context.Context, tg.GlobalPrivacySettings) (*tg.GlobalPrivacySettings, error)
}

func (m *Manager) globalPrivacyClient() (globalPrivacyAPI, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil {
		return nil, "", ErrPrivacyNotConnected
	}
	return m.client.API(), strconv.FormatInt(m.self.ID, 10), nil
}

func (m *Manager) GetReadTimePrivacy(ctx context.Context) (ReadTimePrivacy, error) {
	api, account, err := m.globalPrivacyClient()
	if err != nil {
		return ReadTimePrivacy{}, err
	}
	current, err := api.AccountGetGlobalPrivacySettings(ctx)
	if err != nil {
		return ReadTimePrivacy{}, humanError(err)
	}
	return ReadTimePrivacy{AccountID: account, Hide: current.GetHideReadMarks()}, nil
}

func (m *Manager) SetReadTimePrivacy(ctx context.Context, expectedAccount string, hide bool) (ReadTimePrivacy, error) {
	api, account, err := m.globalPrivacyClient()
	if err != nil {
		return ReadTimePrivacy{}, err
	}
	if account != expectedAccount {
		return ReadTimePrivacy{}, ErrPrivacyAccountChanged
	}
	actual, err := setReadTimePrivacy(ctx, api, hide)
	if err != nil {
		return ReadTimePrivacy{}, humanError(err)
	}
	return ReadTimePrivacy{AccountID: account, Hide: actual}, nil
}

// Telegram takes the whole settings object. Start from the latest server copy
// so toggling exact read times does not reset unrelated account preferences.
func setReadTimePrivacy(ctx context.Context, api globalPrivacyAPI, hide bool) (bool, error) {
	current, err := api.AccountGetGlobalPrivacySettings(ctx)
	if err != nil {
		return false, err
	}
	if current == nil {
		return false, errors.New("Telegram did not return account privacy settings")
	}
	if current.GetHideReadMarks() == hide {
		return hide, nil
	}
	next := *current
	next.SetHideReadMarks(hide)
	saved, err := api.AccountSetGlobalPrivacySettings(ctx, next)
	if err != nil {
		return false, err
	}
	if saved == nil {
		return false, errors.New("Telegram did not confirm the new privacy settings")
	}
	return saved.GetHideReadMarks(), nil
}
