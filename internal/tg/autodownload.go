package tg

import (
	"encoding/json"
	"errors"
	"fmt"
)

// Auto-download rules: what Uno fetches without being asked, and how big a
// thing it will fetch that way.
//
// The rules are one set for every connection. Telegram Desktop splits them by
// Wi-Fi and mobile; Uno is a Windows app and has no honest way to tell a
// metered connection from an unmetered one without a Windows API call per
// download, so the panel says one set applies everywhere rather than showing
// two tabs that would do the same thing.
const autoDownloadKey = "auto-download.v1"

// AutoDownloadRules is the four rows and the size limit that decides the two
// media kinds.
type AutoDownloadRules struct {
	Photos  bool `json:"photos"`
	Videos  bool `json:"videos"`
	Files   bool `json:"files"`
	Voice   bool `json:"voice"`
	LimitMB int  `json:"limit_mb"`
}

// The largest limit the panel accepts, in megabytes. A number past this is a
// typo, not an intention.
const maxAutoDownloadMB = 2000

// ErrAutoDownloadInvalid is a rule set that cannot be stored.
var ErrAutoDownloadInvalid = errors.New("those auto-download rules are not valid")

// DefaultAutoDownload is what a person who never opens the section gets, which
// is what Telegram Desktop ships: photos, videos and voice notes arrive, files
// wait for a click, and nothing above ten megabytes is pulled unasked.
func DefaultAutoDownload() AutoDownloadRules {
	return AutoDownloadRules{Photos: true, Videos: true, Files: false, Voice: true, LimitMB: 10}
}

// AutoDownload returns the stored rules, or the defaults when none are stored
// or the stored value cannot be read. A missing or broken setting must not mean
// "download everything" or "download nothing": it means the ordinary client.
func (m *Manager) AutoDownload() AutoDownloadRules {
	if m.st == nil {
		return DefaultAutoDownload()
	}
	raw, ok := m.st.GetKV(autoDownloadKey)
	if !ok || raw == "" {
		return DefaultAutoDownload()
	}
	rules := DefaultAutoDownload()
	if err := json.Unmarshal([]byte(raw), &rules); err != nil {
		return DefaultAutoDownload()
	}
	if rules.LimitMB <= 0 || rules.LimitMB > maxAutoDownloadMB {
		rules.LimitMB = DefaultAutoDownload().LimitMB
	}
	return rules
}

// SetAutoDownload validates and stores the rules.
func (m *Manager) SetAutoDownload(rules AutoDownloadRules) error {
	if rules.LimitMB < 1 || rules.LimitMB > maxAutoDownloadMB {
		return fmt.Errorf("%w: the size limit has to be from 1 to %d megabytes", ErrAutoDownloadInvalid, maxAutoDownloadMB)
	}
	if m.st == nil {
		return errors.New("no local store to keep the setting in")
	}
	raw, err := json.Marshal(rules)
	if err != nil {
		return err
	}
	if err := m.st.PutKV(autoDownloadKey, string(raw)); err != nil {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "auto_download", Data: rules})
	}
	return nil
}

// Media kinds the rules name. The download path and the panel use these
// strings, so a rule and a message cannot drift apart.
const (
	AutoDownloadPhoto = "photo"
	AutoDownloadVideo = "video"
	AutoDownloadFile  = "file"
	AutoDownloadVoice = "voice"
)

// Allows is the gate the download path asks before it fetches media nobody
// clicked on.
//
// A size of zero means Telegram did not say how big the thing is, and an
// unknown size is not a small size: nothing is fetched automatically on a guess
// about how much of the disk it will spend. Every kind pays the limit, files
// and voice included - a rule that stopped short of the limit for a kind was a
// promise about bounded fetches that did not hold. The limit is inclusive, so a
// file exactly at it is inside.
func (r AutoDownloadRules) Allows(kind string, sizeBytes int64) bool {
	switch kind {
	case AutoDownloadPhoto:
		if !r.Photos {
			return false
		}
	case AutoDownloadVideo:
		if !r.Videos {
			return false
		}
	case AutoDownloadFile:
		if !r.Files {
			return false
		}
	case AutoDownloadVoice:
		if !r.Voice {
			return false
		}
	default:
		// A kind no row names is not fetched automatically.
		return false
	}
	if sizeBytes <= 0 {
		return false
	}
	return sizeBytes <= int64(r.LimitMB)*1_000_000
}

// autoDownloadKind maps a message's media kind to the rule that governs it. An
// empty answer means no rule names this kind, and a kind no rule names is not
// fetched automatically: the panel did not offer to control it, so it stays
// click-to-fetch rather than becoming the one thing nothing bounds.
func autoDownloadKind(mediaKind string) string {
	switch mediaKind {
	case "photo":
		return AutoDownloadPhoto
	case "video":
		return AutoDownloadVideo
	case "voice":
		return AutoDownloadVoice
	case "file", "audio", "document":
		return AutoDownloadFile
	default:
		return ""
	}
}
