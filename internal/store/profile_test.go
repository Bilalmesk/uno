package store

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestProfileOwnerPreservesLegacyAndRejectsOtherTelegramAccount(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.UpsertPeer(Peer{Key: "user:42", Kind: KindUser, ID: 42, Self: true}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.ClaimTelegramOwner(56); ok || err != nil {
		t.Fatalf("other account claimed legacy profile: %v %v", ok, err)
	}
	if ok, err := st.ClaimTelegramOwner(42); !ok || err != nil {
		t.Fatalf("original account cannot restore profile: %v %v", ok, err)
	}
	if err := st.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.ClaimTelegramOwner(56); ok || err != nil {
		t.Fatalf("sign-out let another account attach to saved profile: %v %v", ok, err)
	}
}

func TestAmbiguousLegacyProfileFailsClosedWithoutChangingCache(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for _, p := range []Peer{
		{Key: "user:42", Kind: KindUser, ID: 42, Self: true},
		{Key: "user:56", Kind: KindUser, ID: 56, Self: true},
	} {
		if err := st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
	}
	if ok, err := st.ClaimTelegramOwner(42); ok || !errors.Is(err, ErrAmbiguousProfile) {
		t.Fatalf("ambiguous profile was adopted: %v %v", ok, err)
	}
	p, err := st.Peers()
	if err != nil || len(p) != 2 {
		t.Fatalf("original data changed: %+v %v", p, err)
	}
	if _, ok := st.GetKV("uno.profile.telegram-owner.v1"); ok {
		t.Fatal("an owner was written to the ambiguous profile")
	}
}
