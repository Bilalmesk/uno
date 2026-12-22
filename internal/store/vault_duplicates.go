package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// VaultDuplicateSource identifies one exact indexed document, not a parsed title.
// Generation prevents replaced/deleted slots from inheriting reviewed evidence,
// even if the original document returns. Quality may be empty. Callers must obtain
// sources and their Store from the same active account context.
type VaultDuplicateSource struct {
	PeerKey    string
	MsgID      int
	Quality    string
	FileID     int64
	Size       int64
	Generation int64
}

type VaultIdentityProvider string
type VaultIdentityKind string

const (
	VaultProviderTMDb  VaultIdentityProvider = "tmdb"
	VaultIdentityMovie VaultIdentityKind     = "movie"
	VaultIdentityTV    VaultIdentityKind     = "tv"
)

// VaultVerifiedIdentity is evidence verified for the exact source, scoped to a
// provider's media-kind namespace. A raw search result is not verification.
type VaultVerifiedIdentity struct {
	Provider VaultIdentityProvider
	Kind     VaultIdentityKind
	ID       int64
}

type VaultDuplicateBasis string

const (
	VaultDuplicateVerified   VaultDuplicateBasis = "verified"
	VaultDuplicateExplicit   VaultDuplicateBasis = "explicit"
	VaultDuplicateConflicted VaultDuplicateBasis = "conflicted"
)

// VaultDuplicateGroup is a presentation-only overlay. The zero result is
// ungrouped. A conflicted explicit group discloses no grouping members.
// Verified results are ordered by exact source key; NextAfter is the exclusive
// cursor for another page. Identity is populated only for verified groups.
// Explicit groups are returned whole and capped.
type VaultDuplicateGroup struct {
	Basis      VaultDuplicateBasis
	ExplicitID int64
	Identity   VaultVerifiedIdentity
	Members    []VaultDuplicateSource
	NextAfter  *VaultDuplicateSource
}

const vaultDuplicatePageSize = 64
const vaultExplicitGroupLimit = 64

var (
	ErrVaultDuplicateInvalid  = errors.New("invalid Vault duplicate evidence")
	ErrVaultDuplicateStale    = errors.New("Vault duplicate source is no longer indexed as reviewed")
	ErrVaultDuplicateConflict = errors.New("Vault duplicate evidence conflicts with an existing decision")
)

func (src VaultDuplicateSource) valid() bool {
	return strings.TrimSpace(src.PeerKey) == src.PeerKey && src.PeerKey != "" &&
		src.MsgID > 0 && src.FileID > 0 && src.Size > 0 && src.Generation >= 0
}

func (id VaultVerifiedIdentity) valid() bool {
	return id.Provider == VaultProviderTMDb && (id.Kind == VaultIdentityMovie || id.Kind == VaultIdentityTV) && id.ID > 0
}

func (src VaultDuplicateSource) args() []any {
	return []any{src.PeerKey, src.MsgID, src.Quality, src.FileID, src.Size, src.Generation}
}

const vaultDuplicateSourceSQL = `SELECT file_id, size, generation
FROM vault_duplicate_current_sources WHERE peer_key = ? AND msg_id = ? AND quality = ?`

// CaptureVaultDuplicateSource reads a review token for one currently indexed
// slot. Trusted verifiers and confirmation controllers must capture it before
// starting verification or displaying a review; do not rebuild it at submit.
func (s *Store) CaptureVaultDuplicateSource(ctx context.Context, peerKey string, msgID int, quality string) (VaultDuplicateSource, error) {
	src := VaultDuplicateSource{PeerKey: peerKey, MsgID: msgID, Quality: quality}
	if peerKey == "" || strings.TrimSpace(peerKey) != peerKey || msgID <= 0 {
		return VaultDuplicateSource{}, ErrVaultDuplicateInvalid
	}
	err := s.db.QueryRowContext(ctx, vaultDuplicateSourceSQL, peerKey, msgID, quality).
		Scan(&src.FileID, &src.Size, &src.Generation)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !src.valid()) {
		return VaultDuplicateSource{}, ErrVaultDuplicateStale
	}
	if err != nil {
		return VaultDuplicateSource{}, fmt.Errorf("capture Vault duplicate source: %w", err)
	}
	return src, nil
}

func vaultDuplicateSourceCurrent(ctx context.Context, tx *sql.Tx, src VaultDuplicateSource) error {
	var fileID, size, generation int64
	err := tx.QueryRowContext(ctx, vaultDuplicateSourceSQL, src.PeerKey, src.MsgID, src.Quality).
		Scan(&fileID, &size, &generation)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (fileID != src.FileID || size != src.Size || generation != src.Generation)) {
		return ErrVaultDuplicateStale
	}
	if err != nil {
		return fmt.Errorf("read Vault duplicate source: %w", err)
	}
	return nil
}

func vaultDuplicateIdentity(ctx context.Context, tx *sql.Tx, src VaultDuplicateSource) (id VaultVerifiedIdentity, err error) {
	err = tx.QueryRowContext(ctx, `SELECT provider, media_kind, provider_id FROM vault_duplicate_verified
WHERE peer_key = ? AND msg_id = ? AND quality = ? AND file_id = ? AND size = ? AND generation = ?`, src.args()...).
		Scan(&id.Provider, &id.Kind, &id.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return VaultVerifiedIdentity{}, nil
	}
	if err != nil {
		return VaultVerifiedIdentity{}, fmt.Errorf("read verified Vault identity: %w", err)
	}
	return id, nil
}

func vaultDuplicateExplicitID(ctx context.Context, tx *sql.Tx, src VaultDuplicateSource) (int64, error) {
	var group int64
	err := tx.QueryRowContext(ctx, `SELECT group_id FROM vault_duplicate_members
WHERE peer_key = ? AND msg_id = ? AND quality = ? AND file_id = ? AND size = ? AND generation = ?`, src.args()...).Scan(&group)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read confirmed Vault duplicate group: %w", err)
	}
	return group, nil
}

// RecordVerifiedVaultIdentity is for a trusted verifier that has independently
// established the typed provider identity for this exact document. Do not call
// it with raw client input, caption similarity or a legacy SeriesKey match.
// Evidence is immutable for a source; a later verified identity for another
// member can expose a conflict without being discarded to preserve a group.
func (s *Store) RecordVerifiedVaultIdentity(ctx context.Context, src VaultDuplicateSource, id VaultVerifiedIdentity) error {
	if !src.valid() || !id.valid() {
		return ErrVaultDuplicateInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := vaultDuplicateSourceCurrent(ctx, tx, src); err != nil {
		return err
	}
	old, err := vaultDuplicateIdentity(ctx, tx, src)
	if err != nil {
		return err
	}
	if old.ID != 0 {
		if old != id {
			return ErrVaultDuplicateConflict
		}
		return nil
	}
	args := append(src.args(), id.Provider, id.Kind, id.ID)
	if _, err := tx.ExecContext(ctx, `INSERT INTO vault_duplicate_verified
(peer_key, msg_id, quality, file_id, size, generation, provider, media_kind, provider_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, args...); err != nil {
		return fmt.Errorf("store verified Vault identity: %w", err)
	}
	return tx.Commit()
}

// ConfirmVaultDuplicateGroup is only for an authorized controller that already
// obtained a person's explicit confirmation of this full, exact source set.
// It does not implicitly grow or union existing groups. Repeating the same
// set is idempotent. Any stale source or conflicting evidence aborts the write.
func (s *Store) ConfirmVaultDuplicateGroup(ctx context.Context, sources []VaultDuplicateSource) (int64, error) {
	if len(sources) < 2 || len(sources) > vaultExplicitGroupLimit {
		return 0, ErrVaultDuplicateInvalid
	}
	seen := make(map[VaultDuplicateSource]struct{}, len(sources))
	for _, src := range sources {
		if !src.valid() {
			return 0, ErrVaultDuplicateInvalid
		}
		if _, ok := seen[src]; ok {
			return 0, ErrVaultDuplicateInvalid
		}
		seen[src] = struct{}{}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var groupID int64
	var identity VaultVerifiedIdentity
	var enrolled int
	for _, src := range sources {
		if err := vaultDuplicateSourceCurrent(ctx, tx, src); err != nil {
			return 0, err
		}
		id, err := vaultDuplicateIdentity(ctx, tx, src)
		if err != nil {
			return 0, err
		}
		if id.ID != 0 {
			if identity.ID != 0 && identity != id {
				return 0, ErrVaultDuplicateConflict
			}
			identity = id
		}
		own, err := vaultDuplicateExplicitID(ctx, tx, src)
		if err != nil {
			return 0, err
		}
		if own > 0 {
			if groupID != 0 && groupID != own {
				return 0, ErrVaultDuplicateConflict
			}
			groupID = own
			enrolled++
		}
	}
	if groupID != 0 {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM vault_duplicate_members WHERE group_id = ?`, groupID).Scan(&count); err != nil {
			return 0, fmt.Errorf("read confirmed Vault group size: %w", err)
		}
		if enrolled != len(sources) || count != enrolled {
			return 0, ErrVaultDuplicateConflict
		}
		return groupID, nil
	}

	res, err := tx.ExecContext(ctx, `INSERT INTO vault_duplicate_groups DEFAULT VALUES`)
	if err != nil {
		return 0, fmt.Errorf("create confirmed Vault group: %w", err)
	}
	groupID, err = res.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("read new Vault group ID: %w", err)
	}
	for _, src := range sources {
		if _, err := tx.ExecContext(ctx, `INSERT INTO vault_duplicate_members
(peer_key, msg_id, quality, file_id, size, generation, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)`, append(src.args(), groupID)...); err != nil {
			return 0, fmt.Errorf("store confirmed Vault group member: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return groupID, nil
}

// An exact join retires evidence for replaced/removed documents at read time;
// no catalog scan or original row is modified. The explicit group's bounded
// member set and verification checks are read from the same snapshot.
func vaultResolveExplicitGroup(ctx context.Context, tx *sql.Tx, groupID int64) (VaultDuplicateGroup, error) {
	rows, err := tx.QueryContext(ctx, `SELECT a.peer_key, a.msg_id, a.quality, a.file_id, a.size, a.generation,
COALESCE(e.provider, ''), COALESCE(e.media_kind, ''), COALESCE(e.provider_id, 0)
FROM vault_duplicate_members a
JOIN vault_duplicate_current_sources v USING(peer_key, msg_id, quality, file_id, size, generation)
LEFT JOIN vault_duplicate_verified e USING(peer_key, msg_id, quality, file_id, size, generation)
WHERE a.group_id = ?
ORDER BY a.peer_key, a.msg_id, a.quality, a.file_id, a.size, a.generation`, groupID)
	if err != nil {
		return VaultDuplicateGroup{}, err
	}
	defer rows.Close()
	var group VaultDuplicateGroup
	var knownIdentity VaultVerifiedIdentity
	for rows.Next() {
		var src VaultDuplicateSource
		var ident VaultVerifiedIdentity
		if err := rows.Scan(&src.PeerKey, &src.MsgID, &src.Quality, &src.FileID, &src.Size, &src.Generation,
			&ident.Provider, &ident.Kind, &ident.ID); err != nil {
			return VaultDuplicateGroup{}, err
		}
		if ident.ID > 0 {
			if knownIdentity.ID > 0 && knownIdentity != ident {
				return VaultDuplicateGroup{Basis: VaultDuplicateConflicted, ExplicitID: groupID}, nil
			}
			knownIdentity = ident
		}
		group.Members = append(group.Members, src)
	}
	if err := rows.Err(); err != nil {
		return VaultDuplicateGroup{}, err
	}
	if len(group.Members) < 2 {
		return VaultDuplicateGroup{}, nil
	}
	group.Basis, group.ExplicitID = VaultDuplicateExplicit, groupID
	return group, nil
}

const vaultVerifiedGroupSQL = `SELECT e.peer_key, e.msg_id, e.quality, e.file_id, e.size, e.generation
FROM vault_duplicate_verified e
JOIN vault_duplicate_current_sources v USING(peer_key, msg_id, quality, file_id, size, generation)
WHERE e.provider = ? AND e.media_kind = ? AND e.provider_id = ?
AND NOT EXISTS (
	SELECT 1 FROM vault_duplicate_members a
	WHERE a.peer_key = e.peer_key AND a.msg_id = e.msg_id AND a.quality = e.quality
	  AND a.file_id = e.file_id AND a.size = e.size AND a.generation = e.generation
)`

const vaultVerifiedGroupAfterSQL = ` AND (e.peer_key, e.msg_id, e.quality, e.file_id, e.size, e.generation) > (?, ?, ?, ?, ?, ?)`
const vaultVerifiedGroupOrderSQL = ` ORDER BY e.peer_key, e.msg_id, e.quality, e.file_id, e.size, e.generation LIMIT ?`

// VaultDuplicateGroupOf reads one on-demand group in an account-local
// snapshot, or the zero result if the source has no active duplicate.
// Pass its NextAfter back with the same source to continue a verified group;
// concurrent index edits may change later pages. It never uses titles or legacy
// series-key matches. A manual decision shadows automatic grouping.
func (s *Store) VaultDuplicateGroupOf(ctx context.Context, source VaultDuplicateSource, after *VaultDuplicateSource) (VaultDuplicateGroup, error) {
	if !source.valid() || (after != nil && !after.valid()) {
		return VaultDuplicateGroup{}, ErrVaultDuplicateInvalid
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return VaultDuplicateGroup{}, err
	}
	defer tx.Rollback()
	if err := vaultDuplicateSourceCurrent(ctx, tx, source); err != nil {
		return VaultDuplicateGroup{}, err
	}
	groupID, err := vaultDuplicateExplicitID(ctx, tx, source)
	if err != nil {
		return VaultDuplicateGroup{}, err
	}
	if groupID != 0 {
		if after != nil {
			return VaultDuplicateGroup{}, ErrVaultDuplicateInvalid
		}
		return vaultResolveExplicitGroup(ctx, tx, groupID)
	}
	id, err := vaultDuplicateIdentity(ctx, tx, source)
	if err != nil || id.ID == 0 {
		return VaultDuplicateGroup{}, err
	}
	query := vaultVerifiedGroupSQL
	args := []any{id.Provider, id.Kind, id.ID}
	if after != nil {
		query += vaultVerifiedGroupAfterSQL
		args = append(args, after.args()...)
	}
	query += vaultVerifiedGroupOrderSQL
	args = append(args, vaultDuplicatePageSize+1)

	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return VaultDuplicateGroup{}, err
	}
	defer rows.Close()
	group := VaultDuplicateGroup{Basis: VaultDuplicateVerified, Identity: id}
	for rows.Next() {
		var src VaultDuplicateSource
		if err := rows.Scan(&src.PeerKey, &src.MsgID, &src.Quality, &src.FileID, &src.Size, &src.Generation); err != nil {
			return VaultDuplicateGroup{}, err
		}
		group.Members = append(group.Members, src)
	}
	if err := rows.Err(); err != nil {
		return VaultDuplicateGroup{}, err
	}
	if after == nil && len(group.Members) < 2 {
		return VaultDuplicateGroup{}, nil
	}
	if len(group.Members) > vaultDuplicatePageSize {
		group.Members = group.Members[:vaultDuplicatePageSize]
		value := group.Members[len(group.Members)-1]
		group.NextAfter = &value
	}
	return group, nil
}
