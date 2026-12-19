package store

import "testing"

func TestJoinRequestsAreScopedPerAccountAndChannel(t *testing.T) {
	st := openTest(t)
	rows := []JoinRequestRow{
		{UserKey: "user:4", UserID: 4, Name: "Karim", Username: "karim", RequestedAt: 100},
		{UserKey: "user:5", UserID: 5, Name: "Hamza", RequestedAt: 200},
	}
	if err := st.ReplaceJoinRequests("7", "channel:42", rows); err != nil {
		t.Fatal(err)
	}
	// The same channel id under another account is another channel: its list
	// starts empty rather than inheriting the first account's people.
	if other, err := st.ListJoinRequests("8", "channel:42"); err != nil || len(other) != 0 {
		t.Fatalf("another account sees %d rows (%v)", len(other), err)
	}
	// A different channel under the same account is a different list too.
	if other, err := st.ListJoinRequests("7", "channel:43"); err != nil || len(other) != 0 {
		t.Fatalf("another channel sees %d rows (%v)", len(other), err)
	}
	got, err := st.ListJoinRequests("7", "channel:42")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].UserKey != "user:5" || got[0].Name != "Hamza" {
		t.Fatalf("newest first: %+v", got)
	}
}

func TestReplaceJoinRequestsDropsSomeoneWhoWithdrew(t *testing.T) {
	st := openTest(t)
	if err := st.ReplaceJoinRequests("7", "channel:42", []JoinRequestRow{
		{UserKey: "user:4", Name: "Karim"}, {UserKey: "user:5", Name: "Hamza"},
	}); err != nil {
		t.Fatal(err)
	}
	// Telegram's list is the whole truth: the one who withdrew is gone, not
	// left behind as a row nobody can act on.
	if err := st.ReplaceJoinRequests("7", "channel:42", []JoinRequestRow{{UserKey: "user:5", Name: "Hamza"}}); err != nil {
		t.Fatal(err)
	}
	got, err := st.ListJoinRequests("7", "channel:42")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].UserKey != "user:5" {
		t.Fatalf("after the replace: %+v", got)
	}
}

func TestADecisionDropsTheCachedRowOnce(t *testing.T) {
	st := openTest(t)
	if err := st.ReplaceJoinRequests("7", "channel:42", []JoinRequestRow{{UserKey: "user:4", Name: "Karim"}}); err != nil {
		t.Fatal(err)
	}
	dropped, err := st.DropJoinRequest("7", "channel:42", "user:4")
	if err != nil || !dropped {
		t.Fatalf("drop: %v %v", dropped, err)
	}
	again, err := st.DropJoinRequest("7", "channel:42", "user:4")
	if err != nil || again {
		t.Fatalf("a second drop must not claim it removed anything: %v %v", again, err)
	}
	got, err := st.ListJoinRequests("7", "channel:42")
	if err != nil || len(got) != 0 {
		t.Fatalf("the row is still cached: %+v %v", got, err)
	}
}

func TestADecisionUnderAnotherAccountLeavesTheRowAlone(t *testing.T) {
	st := openTest(t)
	if err := st.ReplaceJoinRequests("7", "channel:42", []JoinRequestRow{{UserKey: "user:4", Name: "Karim"}}); err != nil {
		t.Fatal(err)
	}
	if dropped, err := st.DropJoinRequest("8", "channel:42", "user:4"); dropped || err != nil {
		t.Fatalf("another account's decision touched this row: %v %v", dropped, err)
	}
	if got, err := st.ListJoinRequests("7", "channel:42"); err != nil || len(got) != 1 {
		t.Fatalf("the row went missing: %+v %v", got, err)
	}
}

// Profiles have separate store files. Wiping the one that signs out must
// include its old join-request rows without touching another profile.
func TestWipeAccountClearsOnlyItsLegacyJoinRequests(t *testing.T) {
	signingOut, stayingIn := openTest(t), openTest(t)
	for _, entry := range []struct {
		account string
		st      *Store
	}{
		{"7", signingOut},
		{"8", stayingIn},
	} {
		if err := entry.st.ReplaceJoinRequests(entry.account, "channel:42", []JoinRequestRow{{UserID: 9, Name: "Fixture applicant"}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := signingOut.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	if rows, err := signingOut.ListJoinRequests("7", "channel:42"); err != nil || len(rows) != 0 {
		t.Errorf("signed-out profile did not clear its legacy applicant rows: %v", err)
	}
	if rows, err := stayingIn.ListJoinRequests("8", "channel:42"); err != nil || len(rows) != 1 || rows[0].UserKey != "user:9" {
		t.Errorf("clearing one profile altered another profile: %v", err)
	}
}
