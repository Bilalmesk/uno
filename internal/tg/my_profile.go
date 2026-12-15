package tg

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

var (
	ErrMyProfileNotConnected   = errors.New("Sign in to Telegram to edit your profile.")
	ErrMyProfileAccountChanged = errors.New("The active account changed. Reopen the profile editor.")
	ErrMyProfileUnavailable    = errors.New("Could not load your Telegram profile.")
	ErrMyProfileInvalidName    = errors.New("Enter a valid first and last name.")
	ErrMyProfileInvalidBio     = errors.New("The bio is too long or contains unsupported characters.")
	ErrMyProfileUnconfirmed    = errors.New("Could not confirm the save. Reopen your profile to check Telegram before trying again.")
)

// MyProfile deliberately excludes phone, usernames, access hashes and any
// other users returned by users.getFullUser. Bio is never stored by this view.
type MyProfile struct {
	AccountID string `json:"account_id"`
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
	Bio       string `json:"bio"`
	NameLimit int    `json:"name_limit"`
	BioLimit  int    `json:"bio_limit"`
}

type MyProfilePatch struct {
	AccountID string  `json:"account_id"`
	FirstName *string `json:"first_name,omitempty"`
	LastName  *string `json:"last_name,omitempty"`
	Bio       *string `json:"bio,omitempty"`
}

func (p MyProfilePatch) Empty() bool { return p.FirstName == nil && p.LastName == nil && p.Bio == nil }

type myProfileAPI interface {
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
	HelpGetAppConfig(context.Context, int) (tg.HelpAppConfigClass, error)
	AccountUpdateProfile(context.Context, *tg.AccountUpdateProfileRequest) (tg.UserClass, error)
}

type myProfileSession struct {
	api     myProfileAPI
	id      int64
	current func() bool
}

func (m *Manager) myProfileSession() (myProfileSession, *telegram.Client, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil || m.self.ID <= 0 || m.logoutCleanup != 0 {
		return myProfileSession{}, nil, ErrMyProfileNotConnected
	}
	client, id := m.client, m.self.ID
	return myProfileSession{api: client.API(), id: id, current: func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.isMyProfileLocked(client, id)
	}}, client, nil
}

func (m *Manager) isMyProfileLocked(client *telegram.Client, id int64) bool {
	return m.state == StateReady && m.logoutCleanup == 0 && m.client == client && m.self != nil && m.self.ID == id
}

func (m *Manager) GetMyProfile(ctx context.Context) (MyProfile, error) {
	session, _, err := m.myProfileSession()
	if err != nil {
		return MyProfile{}, err
	}
	return session.get(ctx)
}

func (m *Manager) SaveMyProfile(ctx context.Context, patch MyProfilePatch) (MyProfile, error) {
	session, client, err := m.myProfileSession()
	if err != nil {
		return MyProfile{}, err
	}
	profile, err := session.save(ctx, patch)
	if err != nil {
		return MyProfile{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.isMyProfileLocked(client, session.id) {
		return MyProfile{}, ErrMyProfileAccountChanged
	}
	// Preserve photo/username/phone that may have changed independently. Don't
	// touch the store or broadcast the bio to other local views.
	self := *m.self
	self.FirstName, self.LastName = profile.FirstName, profile.LastName
	m.self = &self
	return profile, nil
}

const myProfileNameLimit = 64 // Uno input cap; Telegram still validates its own fields.

func myProfileBioLimit(config tg.HelpAppConfigClass, premium bool) int {
	key, fallback := "about_length_limit_default", 70
	if premium {
		key, fallback = "about_length_limit_premium", 140
	}
	app, ok := config.(*tg.HelpAppConfig)
	if !ok || app == nil {
		return fallback
	}
	values, ok := app.Config.(*tg.JSONObject)
	if !ok || values == nil {
		return fallback
	}
	for _, member := range values.Value {
		if member.Key != key {
			continue
		}
		if size, ok := member.Value.(*tg.JSONNumber); ok && size != nil &&
			size.Value >= 1 && size.Value <= 1024 && size.Value == float64(int(size.Value)) {
			return int(size.Value)
		}
		return fallback
	}
	return fallback
}

func (s myProfileSession) ownFull(ctx context.Context) (*tg.User, string, error) {
	if !s.current() {
		return nil, "", ErrMyProfileAccountChanged
	}
	full, err := s.api.UsersGetFullUser(ctx, &tg.InputUserSelf{})
	if !s.current() {
		return nil, "", ErrMyProfileAccountChanged
	}
	if err != nil || full == nil || full.FullUser.ID != s.id {
		return nil, "", ErrMyProfileUnavailable
	}
	for _, candidate := range full.Users {
		if user, ok := candidate.(*tg.User); ok && user != nil && user.ID == s.id && user.Self && !user.Deleted && !user.Min {
			return user, full.FullUser.About, nil
		}
	}
	return nil, "", ErrMyProfileUnavailable
}

func (s myProfileSession) get(ctx context.Context) (MyProfile, error) {
	user, about, err := s.ownFull(ctx)
	if err != nil {
		return MyProfile{}, err
	}
	config, _ := s.api.HelpGetAppConfig(ctx, 0)
	if !s.current() {
		return MyProfile{}, ErrMyProfileAccountChanged
	}
	return MyProfile{
		AccountID: strconv.FormatInt(s.id, 10), FirstName: user.FirstName, LastName: user.LastName,
		Bio: about, NameLimit: myProfileNameLimit, BioLimit: myProfileBioLimit(config, user.Premium),
	}, nil
}

func validProfileName(name string) bool {
	// Match HTML maxlength and a desktop Unicode line editor (UTF-16 units).
	units := 0
	for _, r := range name {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return false
		}
		units++
		if r > 0xFFFF {
			units++
		}
	}
	return utf8.ValidString(name) && units <= myProfileNameLimit
}

func (p MyProfilePatch) request(before MyProfile) (*tg.AccountUpdateProfileRequest, error) {
	request := &tg.AccountUpdateProfileRequest{}
	if p.FirstName != nil {
		value := strings.TrimSpace(*p.FirstName)
		if value == "" || !validProfileName(value) {
			return nil, ErrMyProfileInvalidName
		}
		if value != before.FirstName {
			request.SetFirstName(value)
		}
	}
	if p.LastName != nil {
		value := strings.TrimSpace(*p.LastName)
		if !validProfileName(value) {
			return nil, ErrMyProfileInvalidName
		}
		if value != before.LastName {
			request.SetLastName(value)
		}
	}
	if p.Bio != nil {
		value := strings.TrimSpace(*p.Bio)
		// Telegram Desktop counts Unicode characters, not the encoded
		// bytes. Arabic letters must count once, as Latin letters do.
		if !utf8.ValidString(value) || utf8.RuneCountInString(value) > before.BioLimit ||
			strings.ContainsAny(value, "\r\n\u2028\u2029") ||
			strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return nil, ErrMyProfileInvalidBio
		}
		if value != before.Bio {
			request.SetAbout(value)
		}
	}
	return request, nil
}

func (s myProfileSession) save(ctx context.Context, patch MyProfilePatch) (MyProfile, error) {
	if patch.AccountID != strconv.FormatInt(s.id, 10) || !s.current() {
		return MyProfile{}, ErrMyProfileAccountChanged
	}
	before, err := s.get(ctx)
	if err != nil {
		return MyProfile{}, err
	}
	request, err := patch.request(before)
	if err != nil {
		return MyProfile{}, err
	}
	if request.Flags == 0 {
		return before, nil
	}
	if !s.current() {
		return MyProfile{}, ErrMyProfileAccountChanged
	}
	// Switching accounts cancels this lease before the old manager retires.
	// A cancelled config lookup must not fall back to starting a mutation.
	if ctx.Err() != nil {
		return MyProfile{}, ErrMyProfileUnavailable
	}
	result, err := s.api.AccountUpdateProfile(ctx, request)
	if !s.current() {
		return MyProfile{}, ErrMyProfileAccountChanged
	}
	if tgerr.Is(err, "FIRSTNAME_INVALID", "LASTNAME_INVALID") {
		return MyProfile{}, ErrMyProfileInvalidName
	}
	if tgerr.Is(err, "ABOUT_TOO_LONG", "ABOUT_LONG") {
		return MyProfile{}, ErrMyProfileInvalidBio
	}
	user, ok := result.(*tg.User)
	if err != nil || !ok || user == nil || user.ID != s.id || !user.Self || user.Deleted || user.Min {
		return MyProfile{}, ErrMyProfileUnconfirmed
	}
	// updateProfile returns User, not UserFull.About. Only report a saved
	// bio once it was read back; an uncertain write must never auto-repeat.
	fresh, about, err := s.ownFull(ctx)
	if errors.Is(err, ErrMyProfileAccountChanged) {
		return MyProfile{}, err
	}
	if err != nil {
		return MyProfile{}, ErrMyProfileUnconfirmed
	}
	if first, present := request.GetFirstName(); present && first != fresh.FirstName {
		return MyProfile{}, ErrMyProfileUnconfirmed
	}
	if last, present := request.GetLastName(); present && last != fresh.LastName {
		return MyProfile{}, ErrMyProfileUnconfirmed
	}
	if bio, present := request.GetAbout(); present && bio != about {
		return MyProfile{}, ErrMyProfileUnconfirmed
	}
	before.FirstName, before.LastName, before.Bio = fresh.FirstName, fresh.LastName, about
	return before, nil
}
