package tg

import (
	"context"
	"errors"
	"strconv"

	"github.com/gotd/td/tg"
)

var (
	ErrSessionsNotConnected   = errors.New("Sign in to Telegram to see your active sessions.")
	ErrSessionsAccountChanged = errors.New("The active account changed. Reopen Settings.")
	ErrSessionsUnavailable    = errors.New("The active sessions list could not be verified. Refresh the list.")
	ErrSessionsUnknown        = errors.New("That session no longer exists. Refresh the list.")
	ErrSessionsCurrent        = errors.New("This is the device you are using. Sign out to end this session.")
)

// AccountSession is one logged-in session Telegram reports for this account.
// It is the read-only view the Settings list draws: device, where it signed in
// and when it was last active. Hash is the handle reset uses and is not a
// secret: Telegram returns it in the same reply as the rest of the row.
type AccountSession struct {
	Hash         string `json:"hash"`
	Current      bool   `json:"current"`
	DeviceModel  string `json:"device_model"`
	Platform     string `json:"platform"`
	AppName      string `json:"app_name"`
	AppVersion   string `json:"app_version"`
	OfficialApp  bool   `json:"official_app"`
	DateCreated  int    `json:"date_created"`
	DateActive   int    `json:"date_active"`
	IP           string `json:"ip"`
	Country      string `json:"country"`
	Unconfirmed  bool   `json:"unconfirmed"`
	PasswordPend bool   `json:"password_pending"`
}

// AccountSessions is the sessions list and Telegram's own session TTL.
type AccountSessions struct {
	AccountID string           `json:"account_id"`
	TTLDays   int              `json:"ttl_days"`
	Sessions  []AccountSession `json:"sessions"`
}

type accountSessionsAPI interface {
	AccountGetAuthorizations(context.Context) (*tg.AccountAuthorizations, error)
	AccountResetAuthorization(context.Context, int64) (bool, error)
}

func (m *Manager) accountSessionsClient() (accountSessionsAPI, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil || m.self.ID <= 0 {
		return nil, "", ErrSessionsNotConnected
	}
	return m.client.API(), strconv.FormatInt(m.self.ID, 10), nil
}

// GetAccountSessions lists the sessions Telegram says belong to this account.
// The current session is always marked: Telegram's own authorizations list
// says which one this connection is, and a list where nothing is current would
// offer to end the session the reader is using.
func (m *Manager) GetAccountSessions(ctx context.Context) (AccountSessions, error) {
	api, account, err := m.accountSessionsClient()
	if err != nil {
		return AccountSessions{}, err
	}
	return listAccountSessions(ctx, api, account)
}

func listAccountSessions(ctx context.Context, api accountSessionsAPI, account string) (AccountSessions, error) {
	res, err := api.AccountGetAuthorizations(ctx)
	if err != nil {
		return AccountSessions{}, humanError(err)
	}
	if !validAccountAuthorizations(res) {
		return AccountSessions{}, ErrSessionsUnavailable
	}
	return accountSessionsFrom(account, res), nil
}

// validAccountAuthorizations requires exactly one current device and a
// unique handle for each row. Only the current device may use a zero handle.
func validAccountAuthorizations(res *tg.AccountAuthorizations) bool {
	if res == nil {
		return false
	}
	current := 0
	seen := make(map[int64]struct{}, len(res.Authorizations))
	for _, a := range res.Authorizations {
		if _, duplicate := seen[a.Hash]; duplicate || (!a.Current && a.Hash == 0) {
			return false
		}
		seen[a.Hash] = struct{}{}
		if a.Current {
			current++
		}
	}
	return current == 1
}

// accountSessionsFrom renders a previously verified authorization list.
func accountSessionsFrom(account string, res *tg.AccountAuthorizations) AccountSessions {
	out := AccountSessions{AccountID: account, Sessions: []AccountSession{}}
	out.TTLDays = res.AuthorizationTTLDays
	for _, a := range res.Authorizations {
		out.Sessions = append(out.Sessions, AccountSession{
			Hash:         strconv.FormatInt(a.Hash, 10),
			Current:      a.Current,
			DeviceModel:  a.DeviceModel,
			Platform:     a.Platform,
			AppName:      a.AppName,
			AppVersion:   a.AppVersion,
			OfficialApp:  a.OfficialApp,
			DateCreated:  a.DateCreated,
			DateActive:   a.DateActive,
			IP:           a.IP,
			Country:      a.Country,
			Unconfirmed:  a.Unconfirmed,
			PasswordPend: a.PasswordPending,
		})
	}
	return out
}

// EndAccountSession terminates one of the account's sessions by the hash from
// GetAccountSessions. Ending the session the reader is using is refused here:
// that path is Sign out, which also cleans up what this profile cached.
func (m *Manager) EndAccountSession(ctx context.Context, expectedAccount, hash string) (bool, error) {
	api, account, err := m.accountSessionsClient()
	if err != nil {
		return false, err
	}
	if account != expectedAccount {
		return false, ErrSessionsAccountChanged
	}
	return endAccountSession(ctx, api, hash)
}

// endAccountSession re-reads the list before resetting so the current session
// is refused and a stale hash is named as gone before Telegram is asked.
func endAccountSession(ctx context.Context, api accountSessionsAPI, hash string) (bool, error) {
	value, err := strconv.ParseInt(hash, 10, 64)
	if err != nil || value == 0 {
		return false, ErrSessionsUnknown
	}
	current, err := api.AccountGetAuthorizations(ctx)
	if err != nil {
		return false, humanError(err)
	}
	if !validAccountAuthorizations(current) {
		return false, ErrSessionsUnavailable
	}
	found := false
	for _, a := range current.Authorizations {
		if a.Hash != value {
			continue
		}
		if a.Current {
			return false, ErrSessionsCurrent
		}
		found = true
		break
	}
	if !found {
		return false, ErrSessionsUnknown
	}
	ok, err := api.AccountResetAuthorization(ctx, value)
	if err != nil {
		return false, humanError(err)
	}
	return ok, nil
}
