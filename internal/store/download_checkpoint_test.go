package store

import (
	"crypto/sha256"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func TestVaultClaimGenerationDoesNotRepeatAfterManualRetry(t *testing.T) {
	st := openTest(t)
	d := Download{MediaID: "channel:17:5", Path: "synthetic.part"}
	id := enqueue(t, st, d)
	old, ok, err := st.ClaimNextDownload(1000)
	if !ok || err != nil || old.ID != id {
		t.Fatalf("first claim: %+v %v %v", old, ok, err)
	}
	if changed, err := st.FinishDownloadRun(old, DownloadFailed, "manual retry", 0, nil); !changed || err != nil {
		t.Fatalf("failed transition: %v %v", changed, err)
	}
	enqueue(t, st, d)
	next, ok, err := st.ClaimNextDownload(1001)
	if !ok || err != nil || old.Attempts != next.Attempts || old.VaultGeneration == next.VaultGeneration {
		t.Fatalf("attempt count needs an independent claim generation: %+v %+v %v", old, next, err)
	}
	hash := sha256.Sum256(nil)
	cp := DownloadCheckpoint{DocumentID: 3, Size: 8, PartSize: 4, Digest: hash[:]}
	if err := st.SaveDownloadCheckpoint(old, cp); !errors.Is(err, ErrDownloadRunStale) {
		t.Fatalf("stale checkpoint got %v", err)
	}
	if changed, err := st.FinishDownloadRun(old, DownloadDone, "", 0, func() error {
		t.Fatal("stale claim attempted filesystem publication")
		return nil
	}); changed || err != nil {
		t.Fatalf("stale terminal update: %v %v", changed, err)
	}
	if _, found, err := st.DownloadCheckpoint(next); found || err != nil {
		t.Fatalf("stale claim changed new checkpoint: %v %v", found, err)
	}
	if err := st.SaveDownloadCheckpoint(next, cp); err != nil {
		t.Fatal(err)
	}
}

func TestOverlappingLocalDownloadIDsDoNotShareVaultCheckpoints(t *testing.T) {
	first, second := openTest(t), openTest(t)
	var claims []Download
	for _, st := range []*Store{first, second} {
		enqueue(t, st, Download{MediaID: "channel:17:5", Path: "fixture.part"})
		dl, ok, err := st.ClaimNextDownload(1000)
		if !ok || err != nil {
			t.Fatalf("claim: %+v %v", dl, err)
		}
		claims = append(claims, dl)
	}
	if claims[0].ID != claims[1].ID || claims[0].VaultGeneration != claims[1].VaultGeneration {
		t.Fatal("synthetic account-local ids and generations did not overlap")
	}
	hash := sha256.Sum256(nil)
	if err := first.SaveDownloadCheckpoint(claims[0], DownloadCheckpoint{DocumentID: 3, Size: 8, PartSize: 4, Digest: hash[:]}); err != nil {
		t.Fatal(err)
	}
	if _, found, err := second.DownloadCheckpoint(claims[1]); found || err != nil {
		t.Fatalf("another account saw the prior account checkpoint: %v %v", found, err)
	}
}

func TestVaultCheckpointMigrationLeavesLegacyRowsUntrustedAndUnchanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	legacy := strings.ReplaceAll(schema, "  vault_checkpoint BLOB,\n  vault_generation INTEGER NOT NULL DEFAULT 0,\n", "")
	if _, err := db.Exec(legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO downloads (media_id,path,offset,part_size,parts_total,parts_done)
VALUES ('fixture','legacy.part',512,512,4,X'01')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	dl, ok, err := st.ClaimNextDownload(1000)
	if !ok || err != nil || dl.Offset != 512 || dl.VaultGeneration != 1 {
		t.Fatalf("existing job was rewritten: %+v %v %v", dl, ok, err)
	}
	if _, found, err := st.DownloadCheckpoint(dl); found || err != nil {
		t.Fatalf("legacy bitmap became falsely trusted: %v %v", found, err)
	}
	if partSize, total, done, err := st.DownloadParts(dl.ID); err != nil || partSize != 512 || total != 4 || !done[0] {
		t.Fatalf("legacy bitmap changed: %d %d %v %v", partSize, total, done, err)
	}
}

// A same-profile stop and restart refuses the finishing callback, so the claim
// has to be handed back by a conditional update. Only the exact claim may be
// released, and only while it still owns the row.
func TestAbandonDownloadRunReleasesOnlyItsOwnClaim(t *testing.T) {
	st := openTest(t)
	d := Download{MediaID: "channel:17:5", Path: "synthetic.part"}
	id := enqueue(t, st, d)
	claim, ok, err := st.ClaimNextDownload(1000)
	if !ok || err != nil || claim.ID != id {
		t.Fatalf("claim: %+v %v %v", claim, ok, err)
	}
	hash := sha256.Sum256([]byte("verified prefix"))
	cp := DownloadCheckpoint{DocumentID: 7, Size: 16, PartSize: 16, Prefix: 16, Digest: hash[:]}
	if err := st.SaveDownloadCheckpoint(claim, cp); err != nil {
		t.Fatalf("checkpoint: %v", err)
	}
	changed, err := st.AbandonDownloadRun(claim, "restart")
	if !changed || err != nil {
		t.Fatalf("release of its own claim: %v %v", changed, err)
	}
	next, ok, err := st.ClaimNextDownload(1001)
	if !ok || err != nil || next.VaultGeneration == claim.VaultGeneration {
		t.Fatalf("released claim is not claimable with a new generation: %+v %+v %v", next, claim, err)
	}
	if got, found, err := st.DownloadCheckpoint(next); err != nil || !found || got.Prefix != cp.Prefix ||
		string(got.Digest) != string(cp.Digest) {
		t.Fatalf("verified prefix did not survive the release: %+v %v %v", got, found, err)
	}
	if changed, err := st.AbandonDownloadRun(claim, "restart"); changed || err != nil {
		t.Fatalf("a superseded claim released the newer one: %v %v", changed, err)
	}
	if changed, err := st.FinishDownloadRun(claim, DownloadDone, "", 0, nil); changed || err != nil {
		t.Fatalf("a superseded claim finished the newer one: %v %v", changed, err)
	}
	if err := st.PauseDownload(next.ID); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.AbandonDownloadRun(next, "restart"); changed || err != nil {
		t.Fatalf("a pause was overwritten: %v %v", changed, err)
	}
	rows, err := st.Downloads()
	if err != nil || len(rows) != 1 || rows[0].State != DownloadPaused {
		t.Fatalf("paused row after a stale release: %+v %v", rows, err)
	}
}
