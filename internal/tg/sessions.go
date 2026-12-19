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
	AccountID  string           `json:"account_id"`
	Generation string           `json:"generation"`
	TTLDays    int              `json:"ttl_days"`
	Sessions   []AccountSession `json:"sessions"`
}

type accountSessionsAPI interface {
	AccountGetAuthorizations(context.Context) (*tg.AccountAuthorizations, error)
	AccountResetAuthorization(context.Context, int64) (bool, error)
}

func (m *Manager) accountSessionsClient(ctx context.Context) (accountSessionsAPI, string, string, func() bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	client, self, run, connection := m.client, m.self, m.runContext, m.sessionsConnection
	token := connection.token()
	if m.state != StateReady || client == nil || self == nil || self.ID <= 0 || run == nil ||
		run.Err() != nil || token == "" || !m.profileVerified.Load() {
		return nil, "", "", nil, ErrSessionsNotConnected
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && run.Err() == nil && m.runContext == run && m.client == client &&
			m.self == self && m.state == StateReady && m.profileVerified.Load() &&
			m.sessionsConnection == connection && connection.token() == token
	}
	return client.API(), strconv.FormatInt(self.ID, 10), token, current, nil
}

// GetAccountSessions lists the verified devices for the exact live connection.
func (m *Manager) GetAccountSessions(ctx context.Context) (AccountSessions, error) {
	api, account, token, current, err := m.accountSessionsClient(ctx)
	if err != nil {
		return AccountSessions{}, err
	}
	list, err := listAccountSessions(ctx, api, account)
	if !current() {
		return AccountSessions{}, ErrSessionsAccountChanged
	}
	list.Generation = token
	return list, err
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
func (m *Manager) EndAccountSession(ctx context.Context, expectedAccount, hash, generation string) (bool, error) {
	api, account, token, current, err := m.accountSessionsClient(ctx)
	if err != nil {
		return false, err
	}
	if account != expectedAccount || generation != token || !current() {
		return false, ErrSessionsAccountChanged
	}
	return endAccountSession(ctx, api, hash, current)
}

// endAccountSession re-reads the list before resetting so the current session
// is refused and a stale hash is named as gone before Telegram is asked.
func endAccountSession(ctx context.Context, api accountSessionsAPI, hash string, stillCurrent func() bool) (bool, error) {
	value, err := strconv.ParseInt(hash, 10, 64)
	if err != nil || value == 0 {
		return false, ErrSessionsUnknown
	}
	if !stillCurrent() {
		return false, ErrSessionsAccountChanged
	}
	current, err := api.AccountGetAuthorizations(ctx)
	if !stillCurrent() {
		return false, ErrSessionsAccountChanged
	}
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
	if !stillCurrent() {
		return false, ErrSessionsAccountChanged
	}
	ok, err := api.AccountResetAuthorization(ctx, value)
	if !stillCurrent() {
		return false, ErrSessionsAccountChanged
	}
	if err != nil {
		return false, humanError(err)
	}
	return ok, nil
}
