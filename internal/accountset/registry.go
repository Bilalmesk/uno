// Package accountset owns Uno's local Telegram profile registry. The original
// profile always lives in the original data directory, with no file migration.
package accountset

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

const Primary = "primary"

const indexFile = "accounts.v1.json"

// profileID is the only definition of a local profile ID: the original
// "primary" profile, or one Uno-generated lowercase hex identifier.
var profileID = regexp.MustCompile(`^(primary|[0-9a-f]{32})$`)

type Profile struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty"`
}

type Registry struct {
	Active   string    `json:"active"`
	Profiles []Profile `json:"profiles"`
}

func RandomID() (string, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(id[:]), nil
}

func (r Registry) Has(id string) bool {
	for _, p := range r.Profiles {
		if p.ID == id {
			return true
		}
	}
	return false
}

func (r Registry) validate() error {
	ids := make(map[string]bool, len(r.Profiles))
	if len(r.Profiles) == 0 {
		return errors.New("the account list is empty")
	}
	for _, p := range r.Profiles {
		if !profileID.MatchString(p.ID) || ids[p.ID] {
			return errors.New("the account list contains an invalid profile")
		}
		ids[p.ID] = true
	}
	if !ids[Primary] || !ids[r.Active] {
		return errors.New("the account list is missing a required profile")
	}
	return nil
}

func Load(root string) (Registry, error) {
	raw, err := os.ReadFile(filepath.Join(root, indexFile))
	if errors.Is(err, os.ErrNotExist) {
		return Registry{Active: Primary, Profiles: []Profile{{ID: Primary}}}, nil
	}
	if err != nil {
		return Registry{}, err
	}
	var r Registry
	if err := json.Unmarshal(raw, &r); err != nil {
		return Registry{}, fmt.Errorf("read saved local accounts: %w", err)
	}
	if err := r.validate(); err != nil {
		return Registry{}, err
	}
	return r, nil
}

// Save atomically replaces only the local profile index. It never copies,
// clears or moves a session, a database or a downloaded file.
func (r Registry) Save(root string) error {
	if err := r.validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(r)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(root, ".accounts-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(raw); err != nil {
		_ = f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(root, indexFile))
}

type Paths struct {
	// Root is the account set's own directory. Credentials that belong to the
	// application rather than to one account are stored there.
	Root          string
	Dir           string
	Session       string
	LegacySession string
}

// ProfilePaths accepts only Uno-generated IDs. Reject redirected account
// directories: a profile must not accidentally use a different profile's DB.
func ProfilePaths(root, id string) (Paths, error) {
	if !profileID.MatchString(id) {
		return Paths{}, errors.New("invalid local account ID")
	}
	if id == Primary {
		return Paths{Root: root, Dir: root, Session: filepath.Join(root, "session.bin"), LegacySession: filepath.Join(root, "session.json")}, nil
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return Paths{}, err
	}
	accounts := filepath.Join(root, "accounts")
	dir := filepath.Join(accounts, id)
	sessions := filepath.Join(root, "account-sessions")
	for _, path := range []string{accounts, dir, sessions} {
		if err := os.Mkdir(path, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return Paths{}, err
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			return Paths{}, err
		}
		rel, err := filepath.Rel(path, real)
		if err != nil || rel != "." {
			return Paths{}, errors.New("the local account directory has been redirected")
		}
		if info, err := os.Stat(path); err != nil || !info.IsDir() {
			return Paths{}, errors.New("the local account directory is unavailable")
		}
	}
	return Paths{Root: filepath.Dir(accounts), Dir: dir, Session: filepath.Join(sessions, id+".bin")}, nil
}
