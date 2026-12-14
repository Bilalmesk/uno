// Package config stores the small amount of local state Uno needs before it
// can talk to Telegram: the developer API credentials, the listen address and
// a few UI preferences.
package config

import (
	"encoding/json"
	"os"
	"path/filepath"

	"uno/internal/secret"
)

// credentialsFile holds the API credentials, encrypted with the platform's
// user-bound key store.
const credentialsFile = "credentials.bin"

type credentials struct {
	APIID   int    `json:"api_id"`
	APIHash string `json:"api_hash"`
}

func saveCredentials(dir string, c credentials) error {
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return secret.Save(dir, credentialsFile, raw)
}

func loadCredentials(dir string) (credentials, bool, error) {
	raw, ok, err := secret.Load(dir, credentialsFile)
	if err != nil || !ok {
		return credentials{}, false, err
	}
	var c credentials
	if err := json.Unmarshal(raw, &c); err != nil {
		return credentials{}, false, err
	}
	return c, true, nil
}

// Config is persisted as JSON in the user's config directory.
type Config struct {
	APIID int `json:"api_id"`
	// APIHash never goes into config.json: it is written to the encrypted
	// credentials file instead, so it is not readable in a plain text editor.
	APIHash     string `json:"-"`
	Addr        string `json:"addr"`
	OpenBrowser bool   `json:"open_browser"`
	Theme       string `json:"theme"`
	DeviceName  string `json:"device_name"`
}

// Default returns the config a fresh install starts from.
func Default() Config {
	return Config{
		Addr:        "127.0.0.1:8787",
		OpenBrowser: true,
		Theme:       "midnight",
		DeviceName:  "Uno Desktop",
	}
}

// Dir returns the per-user state directory, creating it if needed.
func Dir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "uno")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

// Load reads the config, returning defaults for anything missing.
func Load(dir string) (Config, error) {
	cfg := Default()
	raw, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		if os.IsNotExist(err) {
			return cfg, nil
		}
		return cfg, err
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return Default(), err
	}
	if cfg.Addr == "" {
		cfg.Addr = Default().Addr
	}
	if cfg.DeviceName == "" {
		cfg.DeviceName = Default().DeviceName
	}
	if creds, ok, err := loadCredentials(dir); err != nil {
		return cfg, err
	} else if ok {
		cfg.APIHash = creds.APIHash
		if creds.APIID != 0 {
			cfg.APIID = creds.APIID
		}
	}
	return cfg, nil
}

// Save writes the config atomically with owner-only permissions. The API hash
// goes to the encrypted credentials file, not to config.json.
func (c Config) Save(dir string) error {
	if c.APIHash != "" {
		if err := saveCredentials(dir, credentials{APIID: c.APIID, APIHash: c.APIHash}); err != nil {
			return err
		}
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "config.json.tmp")
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "config.json"))
}
