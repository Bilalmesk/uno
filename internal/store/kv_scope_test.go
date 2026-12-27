package store

import "testing"

// A stored preference belongs to the account whose database holds it. Each
// account is opened from its own directory, so the same key in two stores is two
// answers - there is no global copy of a setting that a second account inherits
// or overwrites.
func TestAStoredPreferenceBelongsToItsAccount(t *testing.T) {
	first, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()

	if err := first.PutKV("auto-download.v1", `{"photos":false,"limit_mb":25}`); err != nil {
		t.Fatal(err)
	}
	if _, ok := second.GetKV("auto-download.v1"); ok {
		t.Fatal("a setting written in one account was readable in another")
	}
	if err := second.PutKV("auto-download.v1", `{"photos":true,"limit_mb":5}`); err != nil {
		t.Fatal(err)
	}
	raw, ok := first.GetKV("auto-download.v1")
	if !ok || raw != `{"photos":false,"limit_mb":25}` {
		t.Fatalf("the first account's setting = %q (ok=%v), want its own value", raw, ok)
	}
}
