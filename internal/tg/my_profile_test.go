package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

type fakeMyProfileAPI struct {
	id             int64
	user           tg.User
	about          string
	config         tg.HelpAppConfigClass
	reads          int
	writes         int
	failRead       int
	duringConfig   func()
	flipAfterWrite func()
	last           *tg.AccountUpdateProfileRequest
}

func (f *fakeMyProfileAPI) UsersGetFullUser(_ context.Context, input tg.InputUserClass) (*tg.UsersUserFull, error) {
	if _, own := input.(*tg.InputUserSelf); !own {
		return nil, errors.New("not self")
	}
	f.reads++
	if f.failRead == f.reads {
		return nil, errors.New("synthetic failure with PRIVATE-NAME")
	}
	u := f.user
	return &tg.UsersUserFull{FullUser: tg.UserFull{ID: f.id, About: f.about},
		Users: []tg.UserClass{&tg.User{ID: f.id + 1, FirstName: "Unrelated"}, &u}}, nil
}

func (f *fakeMyProfileAPI) HelpGetAppConfig(context.Context, int) (tg.HelpAppConfigClass, error) {
	if f.duringConfig != nil {
		f.duringConfig()
	}
	return f.config, nil
}

func (f *fakeMyProfileAPI) AccountUpdateProfile(_ context.Context, request *tg.AccountUpdateProfileRequest) (tg.UserClass, error) {
	f.writes++
	f.last = request
	if value, ok := request.GetFirstName(); ok {
		f.user.FirstName = value
	}
	if value, ok := request.GetLastName(); ok {
		f.user.LastName = value
	}
	if value, ok := request.GetAbout(); ok {
		f.about = value
	}
	if f.flipAfterWrite != nil {
		f.flipAfterWrite()
	}
	out := f.user
	return &out, nil
}

func testOwnProfile() *fakeMyProfileAPI {
	return &fakeMyProfileAPI{id: 7, user: tg.User{ID: 7, Self: true, FirstName: "Example", LastName: "Local", Phone: "private"},
		about: "Fixture bio"}
}

func TestMyProfileReadsOnlySelfAndHonorsTelegramBioLimit(t *testing.T) {
	for _, tc := range []struct {
		premium bool
		limit   int
	}{
		{false, 80}, {true, 170},
	} {
		f := testOwnProfile()
		f.user.Premium = tc.premium
		f.config = &tg.HelpAppConfig{Config: &tg.JSONObject{Value: []tg.JSONObjectValue{
			{Key: "about_length_limit_default", Value: &tg.JSONNumber{Value: 80}},
			{Key: "about_length_limit_premium", Value: &tg.JSONNumber{Value: 170}},
		}}}
		profile, err := (myProfileSession{f, 7, func() bool { return true }}).get(context.Background())
		if err != nil || profile.AccountID != "7" || profile.FirstName != "Example" || profile.Bio != "Fixture bio" || profile.BioLimit != tc.limit {
			t.Fatalf("unexpected self response: %+v %v", profile, err)
		}
		if f.writes != 0 {
			t.Fatal("reading issued a write")
		}
	}
	f := testOwnProfile()
	f.user.Self = false
	if _, err := (myProfileSession{f, 7, func() bool { return true }}).get(context.Background()); !errors.Is(err, ErrMyProfileUnavailable) {
		t.Fatalf("accepted a reply without authenticated self: %v", err)
	}
}

func TestMyProfileWritesOnlyChangedFieldsAndCanClearOptionalValues(t *testing.T) {
	f := testOwnProfile()
	patch := MyProfilePatch{AccountID: "7", LastName: new(""), Bio: new("")}
	got, err := (myProfileSession{f, 7, func() bool { return true }}).save(context.Background(), patch)
	if err != nil || f.writes != 1 || f.reads != 2 || got.FirstName != "Example" || got.LastName != "" || got.Bio != "" {
		t.Fatalf("not confirmed: %+v reads=%d writes=%d %v", got, f.reads, f.writes, err)
	}
	if _, present := f.last.GetFirstName(); present {
		t.Fatal("unchanged name sent")
	}
	if last, present := f.last.GetLastName(); !present || last != "" {
		t.Fatal("empty last name was not explicitly sent")
	}
	if bio, present := f.last.GetAbout(); !present || bio != "" {
		t.Fatal("empty bio was not explicitly sent")
	}
}

func TestMyProfileRejectsStaleIdentityMalformedInputAndUnconfirmedWrite(t *testing.T) {
	t.Run("wrong account does not read or write", func(t *testing.T) {
		f := testOwnProfile()
		_, err := (myProfileSession{f, 7, func() bool { return true }}).save(context.Background(), MyProfilePatch{AccountID: "8", FirstName: new("New")})
		if !errors.Is(err, ErrMyProfileAccountChanged) || f.writes != 0 || f.reads != 0 {
			t.Fatalf("unexpected stale result: %v", err)
		}
	})
	t.Run("name and Unicode bio validation separate", func(t *testing.T) {
		f := testOwnProfile()
		s := myProfileSession{f, 7, func() bool { return true }}
		for _, tc := range []struct {
			patch MyProfilePatch
			want  error
		}{
			{MyProfilePatch{AccountID: "7", FirstName: new("   ")}, ErrMyProfileInvalidName},
			{MyProfilePatch{AccountID: "7", FirstName: new(strings.Repeat("🙂", 33))}, ErrMyProfileInvalidName},
			{MyProfilePatch{AccountID: "7", Bio: new(strings.Repeat("ب", 71))}, ErrMyProfileInvalidBio},
			{MyProfilePatch{AccountID: "7", Bio: new("one\ntwo")}, ErrMyProfileInvalidBio},
		} {
			if _, err := s.save(context.Background(), tc.patch); !errors.Is(err, tc.want) || f.writes != 0 {
				t.Fatalf("unexpected validation: %v", err)
			}
		}
	})
	t.Run("Arabic receives the same quota as English", func(t *testing.T) {
		f := testOwnProfile()
		bio := strings.Repeat("ب", 70)
		got, err := (myProfileSession{f, 7, func() bool { return true }}).save(context.Background(), MyProfilePatch{AccountID: "7", Bio: &bio})
		if err != nil || got.Bio != bio || f.writes != 1 {
			t.Fatalf("Arabic counted by bytes: %v", err)
		}
	})
	t.Run("same value is not written", func(t *testing.T) {
		f := testOwnProfile()
		_, err := (myProfileSession{f, 7, func() bool { return true }}).save(context.Background(), MyProfilePatch{AccountID: "7", FirstName: new("Example")})
		if err != nil || f.writes != 0 {
			t.Fatalf("same field required write: %v", err)
		}
	})
	t.Run("cancelled account lease during config cannot start a write", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		f := testOwnProfile()
		f.duringConfig = cancel
		_, err := (myProfileSession{f, 7, func() bool { return true }}).save(ctx, MyProfilePatch{AccountID: "7", Bio: new("Cancelled")})
		if err == nil || f.writes != 0 {
			t.Fatalf("cancelled read reached update: %v (%d writes)", err, f.writes)
		}
	})
	t.Run("late result after switch cannot be used", func(t *testing.T) {
		f := testOwnProfile()
		current := true
		f.flipAfterWrite = func() { current = false }
		_, err := (myProfileSession{f, 7, func() bool { return current }}).save(context.Background(), MyProfilePatch{AccountID: "7", Bio: new("One write")})
		if !errors.Is(err, ErrMyProfileAccountChanged) || f.writes != 1 || f.reads != 1 {
			t.Fatalf("late result consumed: %v", err)
		}
	})
	t.Run("no automatic second write or raw error on lost result", func(t *testing.T) {
		f := testOwnProfile()
		f.failRead = 2
		_, err := (myProfileSession{f, 7, func() bool { return true }}).save(context.Background(), MyProfilePatch{AccountID: "7", Bio: new("One write")})
		if !errors.Is(err, ErrMyProfileUnconfirmed) || strings.Contains(err.Error(), "PRIVATE-NAME") || f.writes != 1 {
			t.Fatalf("unexpected unconfirmed result: %v (%d writes)", err, f.writes)
		}
	})
}
