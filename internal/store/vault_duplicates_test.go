package store

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func putVaultDuplicateTestItem(t *testing.T, st *Store, peer string, msg int, quality string, fileID, size int64, title string) VaultDuplicateSource {
	t.Helper()
	if err := st.PutVaultItem(VaultItem{PeerKey: peer, MsgID: msg, Quality: quality, FileID: fileID,
		Size: size, SeriesKey: "the gift", Title: title, Label: title}); err != nil {
		t.Fatal(err)
	}
	src, err := st.CaptureVaultDuplicateSource(t.Context(), peer, msg, quality)
	if err != nil {
		t.Fatal(err)
	}
	return src
}

func vaultDuplicateTestID(kind VaultIdentityKind, id int64) VaultVerifiedIdentity {
	return VaultVerifiedIdentity{Provider: VaultProviderTMDb, Kind: kind, ID: id}
}

func verifyVaultDuplicateTestSource(t *testing.T, st *Store, source VaultDuplicateSource, id VaultVerifiedIdentity) {
	t.Helper()
	if err := st.RecordVerifiedVaultIdentity(t.Context(), source, id); err != nil {
		t.Fatal(err)
	}
}

func readVaultDuplicateTestGroup(t *testing.T, st *Store, source VaultDuplicateSource) VaultDuplicateGroup {
	t.Helper()
	group, err := st.VaultDuplicateGroupOf(t.Context(), source, nil)
	if err != nil {
		t.Fatal(err)
	}
	return group
}

func TestVaultDuplicateGroupsNeedExactTypedIdentity(t *testing.T) {
	st, otherAccount := openTest(t), openTest(t)
	// These document IDs intentionally exceed JavaScript's exact integer range.
	a := putVaultDuplicateTestItem(t, st, "channel:1", 7, "1080p", 9007199254740993, 618, "The Gift")
	b := putVaultDuplicateTestItem(t, st, "channel:2", 7, "720p", 9007199254740994, 422, "The Gift")
	c := putVaultDuplicateTestItem(t, st, "channel:3", 7, "", 9007199254740995, 313, "The Gift")
	d := putVaultDuplicateTestItem(t, st, "channel:4", 7, "1080p", 9007199254740996, 709, "الهدية")
	_ = putVaultDuplicateTestItem(t, otherAccount, a.PeerKey, a.MsgID, a.Quality, a.FileID, a.Size, "The Gift")

	if err := st.SetMatch(VaultMatch{SeriesKey: "the gift", TMDbID: 10, Title: "The Gift", Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	if g := readVaultDuplicateTestGroup(t, st, a); g.Basis != "" || len(g.Members) != 0 {
		t.Fatalf("a normalized name/legacy confirmation authorized a group: %+v", g)
	}

	movie10 := vaultDuplicateTestID(VaultIdentityMovie, 10)
	bad := movie10
	bad.Provider = ""
	if err := st.RecordVerifiedVaultIdentity(t.Context(), a, bad); !errors.Is(err, ErrVaultDuplicateInvalid) {
		t.Fatalf("untyped provider evidence: %v", err)
	}
	bad = movie10
	bad.Kind = ""
	if err := st.RecordVerifiedVaultIdentity(t.Context(), a, bad); !errors.Is(err, ErrVaultDuplicateInvalid) {
		t.Fatalf("missing kind accepted: %v", err)
	}
	verifyVaultDuplicateTestSource(t, st, a, movie10)
	verifyVaultDuplicateTestSource(t, st, b, vaultDuplicateTestID(VaultIdentityMovie, 11))
	verifyVaultDuplicateTestSource(t, st, c, vaultDuplicateTestID(VaultIdentityTV, 10))
	for _, src := range []VaultDuplicateSource{a, b, c, d} {
		if g := readVaultDuplicateTestGroup(t, st, src); len(g.Members) != 0 || g.Basis != "" {
			t.Fatalf("identical names, type collision or absent evidence authorized a group: %+v", g)
		}
	}

	verifyVaultDuplicateTestSource(t, st, d, movie10)
	verifyVaultDuplicateTestSource(t, st, d, movie10) // immutable idempotent replay
	if err := st.RecordVerifiedVaultIdentity(t.Context(), d, vaultDuplicateTestID(VaultIdentityMovie, 77)); !errors.Is(err, ErrVaultDuplicateConflict) {
		t.Fatalf("overwriting verified evidence: %v", err)
	}
	if g := readVaultDuplicateTestGroup(t, st, a); g.Basis != VaultDuplicateVerified || g.Identity != movie10 || !slices.Equal(g.Members, []VaultDuplicateSource{a, d}) {
		t.Fatalf("expected exact verified aliases across channels: %+v", g)
	}
	if g := readVaultDuplicateTestGroup(t, otherAccount, a); g.Basis != "" {
		t.Fatalf("verified evidence crossed account stores: %+v", g)
	}
}

func TestVaultExplicitGroupsAreExactAndDoNotShadowLaterConflicts(t *testing.T) {
	st := openTest(t)
	a := putVaultDuplicateTestItem(t, st, "channel:a", 7, "1080p", 31, 618, "The Gift")
	b := putVaultDuplicateTestItem(t, st, "channel:b", 7, "720p", 32, 422, "Another title")
	c := putVaultDuplicateTestItem(t, st, "channel:c", 7, "720p", 33, 313, "Alias occurrence")
	movie10 := vaultDuplicateTestID(VaultIdentityMovie, 10)
	verifyVaultDuplicateTestSource(t, st, a, movie10)
	verifyVaultDuplicateTestSource(t, st, c, movie10)

	id, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b})
	if err != nil || id == 0 {
		t.Fatalf("confirm exact set: id %d err %v", id, err)
	}
	if replay, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{b, a}); err != nil || replay != id {
		t.Fatalf("replay exact set changed: %d %v", replay, err)
	}
	if g := readVaultDuplicateTestGroup(t, st, b); g.Basis != VaultDuplicateExplicit || g.ExplicitID != id || !slices.Equal(g.Members, []VaultDuplicateSource{a, b}) {
		t.Fatalf("explicit group absorbed an unreviewed member: %+v", g)
	}
	if g := readVaultDuplicateTestGroup(t, st, b); g.Identity != (VaultVerifiedIdentity{}) {
		t.Fatalf("one member's verified identity leaked to a manual group: %+v", g)
	}
	if g := readVaultDuplicateTestGroup(t, st, c); g.Basis != "" {
		t.Fatalf("verified discovery silently absorbed an explicit member: %+v", g)
	}
	if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b, c}); !errors.Is(err, ErrVaultDuplicateConflict) {
		t.Fatalf("implicit expansion of a prior explicit set: %v", err)
	}

	movie11 := vaultDuplicateTestID(VaultIdentityMovie, 11)
	verifyVaultDuplicateTestSource(t, st, b, movie11)
	if g := readVaultDuplicateTestGroup(t, st, a); g.Basis != VaultDuplicateConflicted || len(g.Members) != 0 || g.ExplicitID != id {
		t.Fatalf("later verified conflict silently left the explicit group active: %+v", g)
	}
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	verified, err := vaultDuplicateIdentity(t.Context(), tx, b)
	_ = tx.Rollback()
	if err != nil || verified != movie11 {
		t.Fatalf("later independent evidence discarded: %+v %v", verified, err)
	}
	if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{b, c}); !errors.Is(err, ErrVaultDuplicateConflict) {
		t.Fatalf("manually merging different verified productions: %v", err)
	}
	if g := readVaultDuplicateTestGroup(t, st, c); g.Basis != "" {
		t.Fatalf("failed confirmation modified an independent source: %+v", g)
	}
}

func TestVaultDuplicateReplacementRetiresOldEvidenceAndPreservesFiles(t *testing.T) {
	st := openTest(t)
	a := putVaultDuplicateTestItem(t, st, "channel:a", 8, "1080p", 41, 600, "The Gift")
	b := putVaultDuplicateTestItem(t, st, "channel:b", 8, "1080p", 42, 600, "The Gift")
	beforeA, err := st.VaultItems(a.PeerKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetMatch(VaultMatch{SeriesKey: "the gift", IMDbID: "tt1234", Title: "The Gift", Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	match, found, err := st.MatchOf("the gift")
	if err != nil || !found {
		t.Fatalf("legacy fixture missing: %v", err)
	}
	path := filepath.Join(t.TempDir(), "saved-resume.part")
	content := []byte("synthetic partial download")
	if err := os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	queueID, err := st.EnqueueDownload(Download{MediaID: "synthetic:8", Variant: b.Quality, FileID: b.FileID,
		PeerKey: b.PeerKey, MsgID: b.MsgID, Size: b.Size, FileName: "Example.mkv", Path: path})
	if err != nil {
		t.Fatal(err)
	}
	queue, found, err := st.GetDownload(queueID)
	if err != nil || !found {
		t.Fatalf("queued fixture missing: %v", err)
	}

	identity := vaultDuplicateTestID(VaultIdentityMovie, 47)
	verifyVaultDuplicateTestSource(t, st, a, identity)
	verifyVaultDuplicateTestSource(t, st, b, identity)
	if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b}); err != nil {
		t.Fatal(err)
	}
	// A size-only identity change is stale too, even at the same peer, message,
	// quality and provider-independent document ID.
	replacement := putVaultDuplicateTestItem(t, st, b.PeerKey, b.MsgID, b.Quality, b.FileID, b.Size+1, "The Gift")
	if _, err := st.VaultDuplicateGroupOf(t.Context(), b, nil); !errors.Is(err, ErrVaultDuplicateStale) {
		t.Fatalf("old exact evidence recognized after replacement: %v", err)
	}
	if err := st.RecordVerifiedVaultIdentity(t.Context(), b, identity); !errors.Is(err, ErrVaultDuplicateStale) {
		t.Fatalf("stale source verification: %v", err)
	}
	for _, src := range []VaultDuplicateSource{replacement, a} {
		if g := readVaultDuplicateTestGroup(t, st, src); g.Basis != "" || len(g.Members) != 0 {
			t.Fatalf("replacement or lone surviving explicit member grouped: %+v", g)
		}
	}
	if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{replacement, b}); !errors.Is(err, ErrVaultDuplicateStale) {
		t.Fatalf("stale manual selection accepted: %v", err)
	}
	if got, err := st.VaultItems(a.PeerKey); err != nil || !reflect.DeepEqual(got, beforeA) {
		t.Fatalf("group modified original link/content: %+v %v", got, err)
	}
	if got, ok, err := st.MatchOf("the gift"); err != nil || !ok || got != match {
		t.Fatalf("legacy verified match changed: %+v %v", got, err)
	}
	if got, ok, err := st.GetDownload(queueID); err != nil || !ok || !reflect.DeepEqual(got, queue) || got.Path != path {
		t.Fatalf("queue/checkpoint identity or path changed: %+v %v", got, err)
	}
	if got, err := os.ReadFile(path); err != nil || !slices.Equal(got, content) {
		t.Fatalf("saved partial content changed: %q %v", got, err)
	}
}

func TestVaultExplicitGroupRollsBackTheWholeSet(t *testing.T) {
	st := openTest(t)
	a := putVaultDuplicateTestItem(t, st, "channel:a", 7, "", 11, 618, "One")
	b := putVaultDuplicateTestItem(t, st, "channel:b", 7, "", 12, 618, "Two")
	if _, err := st.db.Exec(`CREATE TRIGGER fail_second_duplicate BEFORE INSERT ON vault_duplicate_members
WHEN NEW.peer_key = 'channel:b' BEGIN SELECT RAISE(ABORT, 'fixture reject second'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b}); err == nil {
		t.Fatal("fixture did not reject second write")
	}
	for _, table := range []string{"vault_duplicate_groups", "vault_duplicate_members"} {
		var count int
		if err := st.db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("partial transaction in %s: count %d err %v", table, count, err)
		}
	}
}

func TestVaultVerifiedGroupsPageByIdentityIndex(t *testing.T) {
	st := openTest(t)
	const chosen = 400
	id := vaultDuplicateTestID(VaultIdentityTV, chosen)
	var want []VaultDuplicateSource
	for n := 0; n < vaultDuplicatePageSize+5; n++ {
		src := putVaultDuplicateTestItem(t, st, fmt.Sprintf("channel:selected%03d", n), 7, "", int64(10000+n), 88, "Repeated title")
		verifyVaultDuplicateTestSource(t, st, src, id)
		want = append(want, src)
	}
	for n := 0; n < 300; n++ {
		src := putVaultDuplicateTestItem(t, st, fmt.Sprintf("channel:other%03d", n), 7, "", int64(29000+n), 88, "Repeated title")
		verifyVaultDuplicateTestSource(t, st, src, vaultDuplicateTestID(VaultIdentityTV, int64(n+1)))
	}

	first := readVaultDuplicateTestGroup(t, st, want[0])
	if first.Basis != VaultDuplicateVerified || first.NextAfter == nil || !slices.Equal(first.Members, want[:vaultDuplicatePageSize]) {
		t.Fatalf("incorrect first page: %+v", first)
	}
	second, err := st.VaultDuplicateGroupOf(t.Context(), want[0], first.NextAfter)
	if err != nil || second.Basis != VaultDuplicateVerified || second.NextAfter != nil || !slices.Equal(second.Members, want[vaultDuplicatePageSize:]) {
		t.Fatalf("incorrect keyset continuation: %+v %v", second, err)
	}
	for _, cursor := range []*VaultDuplicateSource{nil, first.NextAfter} {
		query := vaultVerifiedGroupSQL
		args := []any{id.Provider, id.Kind, id.ID}
		if cursor != nil {
			query += vaultVerifiedGroupAfterSQL
			args = append(args, cursor.args()...)
		}
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query+vaultVerifiedGroupOrderSQL, append(args, vaultDuplicatePageSize+1)...)
		if err != nil {
			t.Fatal(err)
		}
		var plan []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			plan = append(plan, detail)
		}
		err = rows.Err()
		rows.Close()
		joined := strings.Join(plan, "\n")
		if err != nil || !strings.Contains(joined, "SEARCH e USING COVERING INDEX vault_duplicate_verified_identity (provider=? AND media_kind=? AND provider_id=?") ||
			strings.Contains(joined, "USE TEMP B-TREE") {
			t.Fatalf("expected ordered identity-index lookup, got %q %v", joined, err)
		}
	}
}

func TestVaultDuplicateMigrationDoesNotBackfillAndKeepsConfirmedSet(t *testing.T) {
	path := filepath.Join(t.TempDir(), "account.sqlite")
	legacy, _, ok := strings.Cut(schema, "-- Remember replaced/deleted slots")
	if !ok {
		t.Fatal("additive duplicate schema boundary not found")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(legacy); err != nil {
		t.Fatal(err)
	}
	legacyStore := &Store{db: db}
	for i, peer := range []string{"channel:a", "channel:b"} {
		if err := legacyStore.PutVaultItem(VaultItem{PeerKey: peer, MsgID: 7, FileID: int64(11 + i), Size: 618,
			SeriesKey: "the gift", Title: "The Gift"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := legacyStore.SetMatch(VaultMatch{SeriesKey: "the gift", TMDbID: 10, Confirmed: true}); err != nil {
		t.Fatal(err)
	}
	if err := legacyStore.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	a, err := st.CaptureVaultDuplicateSource(t.Context(), "channel:a", 7, "")
	if err != nil || a.Generation != 0 {
		t.Fatalf("legacy row generation: %+v %v", a, err)
	}
	b, err := st.CaptureVaultDuplicateSource(t.Context(), "channel:b", 7, "")
	if err != nil || b.Generation != 0 {
		t.Fatalf("legacy row generation: %+v %v", b, err)
	}
	if g := readVaultDuplicateTestGroup(t, st, a); g.Basis != "" {
		t.Fatalf("legacy title match was backfilled as exact identity: %+v", g)
	}
	id, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b})
	if err != nil || id <= 0 {
		t.Fatalf("write after additive migration: ID %d err %v", id, err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if g := readVaultDuplicateTestGroup(t, reopened, a); g.ExplicitID != id || !slices.Equal(g.Members, []VaultDuplicateSource{a, b}) {
		t.Fatalf("confirmed set not durable after reopen: %+v", g)
	}
}

func TestVaultDuplicateStampedReviewCannotResurrectAfterRestoringDocument(t *testing.T) {
	for _, removed := range []bool{false, true} {
		name := "replaced and restored"
		if removed {
			name = "deleted and restored"
		}
		t.Run(name, func(t *testing.T) {
			st := openTest(t)
			a := putVaultDuplicateTestItem(t, st, "channel:a", 7, "1080p", 11, 618, "The Gift")
			b := putVaultDuplicateTestItem(t, st, "channel:b", 7, "1080p", 12, 618, "The Gift")
			c := putVaultDuplicateTestItem(t, st, "channel:c", 7, "1080p", 13, 618, "Another print")
			id := vaultDuplicateTestID(VaultIdentityMovie, 50)
			verifyVaultDuplicateTestSource(t, st, a, id)
			verifyVaultDuplicateTestSource(t, st, b, id)
			firstGroup, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, b})
			if err != nil {
				t.Fatal(err)
			}
			if same := putVaultDuplicateTestItem(t, st, a.PeerKey, a.MsgID, a.Quality, a.FileID, a.Size, "New caption"); same != a {
				t.Fatalf("unchanged document rescan invalidated review token: before %+v after %+v", a, same)
			}
			var generationRows int
			if err := st.db.QueryRow(`SELECT COUNT(*) FROM vault_duplicate_slot_generation`).Scan(&generationRows); err != nil || generationRows != 0 {
				t.Fatalf("same-document rescan wrote slot state: %d %v", generationRows, err)
			}
			if g := readVaultDuplicateTestGroup(t, st, b); g.ExplicitID != firstGroup || !slices.Equal(g.Members, []VaultDuplicateSource{a, b}) {
				t.Fatalf("unchanged document rescan affected group: %+v", g)
			}

			wantEpoch := a.Generation + 2
			if removed {
				if _, err := st.db.Exec(`DELETE FROM vault_items WHERE peer_key = ? AND msg_id = ? AND quality = ?`, a.PeerKey, a.MsgID, a.Quality); err != nil {
					t.Fatal(err)
				}
				if _, err := st.CaptureVaultDuplicateSource(t.Context(), a.PeerKey, a.MsgID, a.Quality); !errors.Is(err, ErrVaultDuplicateStale) {
					t.Fatalf("captured a deleted slot: %v", err)
				}
				wantEpoch = a.Generation + 1
			} else {
				changed := putVaultDuplicateTestItem(t, st, a.PeerKey, a.MsgID, a.Quality, 22, a.Size, "The Gift")
				if changed.Generation != a.Generation+1 {
					t.Fatalf("replacement failed to advance generation: %+v", changed)
				}
			}
			restored := putVaultDuplicateTestItem(t, st, a.PeerKey, a.MsgID, a.Quality, a.FileID, a.Size, "The Gift")
			if restored.Generation != wantEpoch {
				t.Fatalf("restored document reused its reviewed generation: old %+v new %+v", a, restored)
			}

			if _, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{a, c}); !errors.Is(err, ErrVaultDuplicateStale) {
				t.Fatalf("stale user confirmation accepted after restoration: %v", err)
			}
			if err := st.RecordVerifiedVaultIdentity(t.Context(), a, id); !errors.Is(err, ErrVaultDuplicateStale) {
				t.Fatalf("stale verifier token accepted after restoration: %v", err)
			}
			if _, err := st.VaultDuplicateGroupOf(t.Context(), a, nil); !errors.Is(err, ErrVaultDuplicateStale) {
				t.Fatalf("stale lookup token accepted after restoration: %v", err)
			}
			verifyVaultDuplicateTestSource(t, st, c, id)
			for _, src := range []VaultDuplicateSource{restored, b, c} {
				if g := readVaultDuplicateTestGroup(t, st, src); g.Basis != "" || len(g.Members) != 0 {
					t.Fatalf("restoration resurrected evidence or explicit membership: source %+v group %+v", src, g)
				}
			}

			verifyVaultDuplicateTestSource(t, st, restored, id)
			if g := readVaultDuplicateTestGroup(t, st, restored); g.Basis != VaultDuplicateVerified || !slices.Equal(g.Members, []VaultDuplicateSource{restored, c}) {
				t.Fatalf("fresh verification did not work independently of old group: %+v", g)
			}
			freshID, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{restored, c})
			if err != nil || freshID == firstGroup || freshID == 0 {
				t.Fatalf("fresh manual confirmation failed or reused the old ID: %d %v", freshID, err)
			}
			if g := readVaultDuplicateTestGroup(t, st, restored); g.ExplicitID != freshID || g.Identity != (VaultVerifiedIdentity{}) ||
				!slices.Equal(g.Members, []VaultDuplicateSource{restored, c}) {
				t.Fatalf("fresh explicit group omitted new epoch or inherited an identity: %+v", g)
			}
		})
	}
}

func TestVaultPendingConfirmationRejectsRestoredUnverifiedSource(t *testing.T) {
	st := openTest(t)
	original := putVaultDuplicateTestItem(t, st, "channel:a", 7, "1080p", 11, 618, "The Gift")
	other := putVaultDuplicateTestItem(t, st, "channel:b", 7, "1080p", 12, 618, "The Gift")

	// A confirmation view is open but has not created any membership/evidence.
	// A size-only change and restore during review must invalidate its exact set.
	_ = putVaultDuplicateTestItem(t, st, original.PeerKey, original.MsgID, original.Quality, original.FileID, 700, "The Gift")
	fresh := putVaultDuplicateTestItem(t, st, original.PeerKey, original.MsgID, original.Quality, original.FileID, original.Size, "The Gift")
	if id, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{original, other}); !errors.Is(err, ErrVaultDuplicateStale) || id != 0 {
		t.Fatalf("unconfirmed stale review was accepted: ID %d, err %v", id, err)
	}
	if g := readVaultDuplicateTestGroup(t, st, other); g.Basis != "" {
		t.Fatalf("rejected stale review created partial group: %+v", g)
	}
	if id, err := st.ConfirmVaultDuplicateGroup(t.Context(), []VaultDuplicateSource{fresh, other}); err != nil || id == 0 {
		t.Fatalf("fresh exact review could not be recorded: ID %d, err %v", id, err)
	}
}
