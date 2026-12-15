package config

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestConcurrentSharedSetupKeepsFirstPair(t *testing.T) {
	root := t.TempDir()
	type result struct {
		id   int
		hash string
		err  error
	}
	start := make(chan struct{})
	out := make(chan result, 2)
	for _, input := range []result{{id: 1001, hash: "fixture-one"}, {id: 1002, hash: "fixture-two"}} {
		go func() {
			<-start
			input.err = SetShared(root, input.id, input.hash)
			out <- input
		}()
	}
	close(start)

	var first result
	for range 2 {
		res := <-out
		if res.err == nil && first.id == 0 {
			first = res
		} else if !errors.Is(res.err, ErrDifferentSharedCredentials) {
			t.Fatalf("competing setup returned %v, expected one canonical pair", res.err)
		}
	}
	id, hash, exists, err := LoadShared(root)
	if first.id == 0 || err != nil || !exists || id != first.id || hash != first.hash {
		t.Fatal("protected storage did not retain the pair from the successful setup")
	}
	if err := SetShared(root, first.id, first.hash); err != nil {
		t.Fatalf("confirming the same pair failed: %v", err)
	}
}

func TestSharedSetupCanRetryAfterProtectedWriteFailure(t *testing.T) {
	root := t.TempDir()
	blocker := filepath.Join(root, sharedCredentialsFile+".tmp")
	if err := os.Mkdir(blocker, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := SetShared(root, 1001, "fixture-first"); err == nil {
		t.Fatal("setup accepted a pair that could not be stored")
	}
	if _, _, ok, err := LoadShared(root); ok || err != nil {
		t.Fatalf("failed write unexpectedly initialized shared credentials: %v %v", ok, err)
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatal(err)
	}
	if err := SetShared(root, 1002, "fixture-retry"); err != nil {
		t.Fatalf("could not retry setup after clearing the blocker: %v", err)
	}
	id, hash, ok, err := LoadShared(root)
	if err != nil || !ok || id != 1002 || hash != "fixture-retry" {
		t.Fatal("the pair from the successful retry was not persisted")
	}
}
