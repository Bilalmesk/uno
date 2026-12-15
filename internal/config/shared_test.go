package config

import (
	"os"
	"path/filepath"
	"testing"
)

// The api_id and api_hash identify the application, not the account. One pair
// for the whole account set, so a second account is never asked for it again.
func TestSharedCredentialsAreStoredOnceAndWin(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "accounts", "one")
	second := filepath.Join(root, "accounts", "two")
	for _, dir := range []string{first, second} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}

	// Nothing stored anywhere: an account has no pair.
	cfg, err := LoadWithShared(first, root)
	if err != nil {
		t.Fatalf("load with no credentials: %v", err)
	}
	if cfg.APIID != 0 || cfg.APIHash != "" {
		t.Fatalf("a fresh set handed out credentials: %d %q", cfg.APIID, cfg.APIHash)
	}

	// The first account seeds the set.
	if err := SeedShared(root, 1234, "first-hash"); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// A later account with no pair of its own uses the set's.
	cfg, err = LoadWithShared(second, root)
	if err != nil {
		t.Fatalf("load fallback: %v", err)
	}
	if cfg.APIID != 1234 || cfg.APIHash != "first-hash" {
		t.Fatalf("second account did not fall back to the set: %d %q", cfg.APIID, cfg.APIHash)
	}

	// A second seed never overwrites what the set already has.
	if err := SeedShared(root, 9999, "other-hash"); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	id, hash, ok, err := LoadShared(root)
	if err != nil || !ok {
		t.Fatalf("load shared: ok=%v err=%v", ok, err)
	}
	if id != 1234 || hash != "first-hash" {
		t.Fatalf("the set's pair was overwritten: %d %q", id, hash)
	}

	// An account with its own copy that disagrees: the set wins, and the
	// account's own copy is still on disk for a rollback.
	if err := (Config{APIID: 777, APIHash: "account-hash"}).Save(first); err != nil {
		t.Fatalf("save account credentials: %v", err)
	}
	cfg, err = LoadWithShared(first, root)
	if err != nil {
		t.Fatalf("load disagreeing: %v", err)
	}
	if cfg.APIID != 1234 || cfg.APIHash != "first-hash" {
		t.Fatalf("the account's copy beat the set: %d %q", cfg.APIID, cfg.APIHash)
	}
	own, err := Load(first)
	if err != nil {
		t.Fatalf("load own: %v", err)
	}
	if own.APIID != 777 || own.APIHash != "account-hash" {
		t.Fatalf("the account's copy was destroyed: %d %q", own.APIID, own.APIHash)
	}

	// With no set at all, an account's own pair still works.
	lonely := t.TempDir()
	if err := (Config{APIID: 42, APIHash: "lonely"}).Save(lonely); err != nil {
		t.Fatalf("save lonely: %v", err)
	}
	cfg, err = LoadWithShared(lonely, filepath.Join(lonely, "no-set"))
	if err != nil {
		t.Fatalf("load lonely: %v", err)
	}
	if cfg.APIID != 42 || cfg.APIHash != "lonely" {
		t.Fatalf("an account with no set lost its pair: %d %q", cfg.APIID, cfg.APIHash)
	}
}
