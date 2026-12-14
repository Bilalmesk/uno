// Package config stores the small amount of local state Uno needs before it
// can talk to Telegram: the developer API credentials, the listen address and
// a few UI preferences.
package config

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Config is persisted as JSON in the user's config directory.
type Config struct {
	APIID       int    `json:"api_id"`
	APIHash     string `json:"api_hash"`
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
	return cfg, nil
}

// Save writes the config atomically with owner-only permissions.
func (c Config) Save(dir string) error {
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
