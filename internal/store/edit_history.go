package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"time"

	"modernc.org/sqlite"
)

// EditVersion is one version a message has had: what it said, and when it said
// it. The timestamp is the edit time of the version that replaced it, which is
// the closest thing Telegram gives us to "this is when this text was current".
type EditVersion struct {
	Text string `json:"text"`
	TS   int64  `json:"ts"`
}

// MaxEditHistory bounds the list. A message edited a hundred times should not
// carry a hundred copies of itself into every page load; the newest versions
// are the ones a person is looking for, and the oldest are the ones nobody
// scrolls back to.
const MaxEditHistory = 20

// decodeEditHistory reads the stored list, and never fails a read over it: a
// row written by a version that stored something else, or a truncated write,
// costs the history rather than the message.
func decodeEditHistory(raw string) []EditVersion {
	if raw == "" {
		return nil
	}
	var versions []EditVersion
	if err := json.Unmarshal([]byte(raw), &versions); err != nil {
		return nil
	}
	out := versions[:0]
	for _, v := range versions {
		if v.Text != "" {
			out = append(out, v)
		}
	}
	return out
}

// previousEditVersions is shared by read and append: an older row or malformed
// optional history must keep the same readable legacy version on the next edit.
func previousEditVersions(raw, prevText string, prevTS int64, current string) []EditVersion {
	versions := decodeEditHistory(raw)
	if len(versions) == 0 && prevText != "" && prevText != current {
		versions = []EditVersion{{Text: prevText, TS: prevTS}}
	}
	return versions
}

// appendEditHistory is called only by the accepted-text replacement arm of the
// message upsert. It uses the same decoder as the reader, not SQLite's JSON
// parser: malformed optional history cannot prevent the current message from
// being stored, and the previously visible legacy text is not overwritten.
func appendEditHistory(raw, prevText string, prevTS int64, current string, currentTS int64) (string, error) {
	versions := previousEditVersions(raw, prevText, prevTS, current)
	if current != "" {
		versions = append(versions, EditVersion{Text: current, TS: currentTS})
	}
	if len(versions) > MaxEditHistory {
		versions = versions[len(versions)-MaxEditHistory:]
	}
	encoded, err := json.Marshal(versions)
	return string(encoded), err
}

// Register before opening any Store connection. The pure scalar is invoked
// inside the existing upsert transaction only when accepted text changes.
// It needs no extra query or migration and makes malformed history recoverable
// without changing the strict retention/protection branches.
func init() {
	if err := sqlite.RegisterDeterministicScalarFunction("uno_append_edit_history", 5,
		func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			// SQLite TEXT values are strings; tolerate BLOBs in old cache rows
			// as database/sql's string scan does.
			text := func(v driver.Value) string {
				switch v := v.(type) {
				case string:
					return v
				case []byte:
					return string(v)
				default:
					return ""
				}
			}
			prevTS, _ := args[2].(int64)
			currentTS, _ := args[4].(int64)
			return appendEditHistory(text(args[0]), text(args[1]), prevTS, text(args[3]), currentTS)
		}); err != nil {
		panic(err)
	}
}

// Versions is every version this message has had, oldest first, ending with
// what it says now. A row written before the history column existed has one
// previous version and no list, so its list is derived from that version rather
// than migrated: the same text the row has always shown, in the same place.
func (m Message) Versions() []EditVersion {
	versions := previousEditVersions(m.EditHistory, m.PrevText, m.PrevTS, m.Text)
	if m.Text != "" && (len(versions) == 0 || versions[len(versions)-1].Text != m.Text) {
		versions = append(versions, EditVersion{Text: m.Text, TS: m.EditTS})
	}
	return versions
}

// KeepKey is where the two keep switches live. The store reads the edit switch
// itself rather than being handed it: the rule below is enforced here, and a
// rule that has to be passed in from outside is a rule that will be missing from
// one of the paths that need it.
const KeepKey = "keep.v1"

// keepEditsOn answers whether the edit switch is on. Anything unreadable means
// off, because a switch we cannot read is not permission.
//
// The answer is kept until PutKV changes it. Every message written asks this
// question, and asking the database every time was one statement per write on
// the hottest path in the store - measured at about a fifth of the cost of an
// upsert - for a value that changes when a person flips a switch.
func (s *Store) keepEditsOn() bool {
	s.keepMu.Lock()
	defer s.keepMu.Unlock()
	if s.keepLoaded {
		return s.keepOn
	}
	s.keepReads++
	raw, ok := s.GetKV(KeepKey)
	on := false
	if ok && raw != "" {
		var settings struct {
			KeepEdits bool `json:"keep_edits"`
		}
		if err := json.Unmarshal([]byte(raw), &settings); err == nil {
			on = settings.KeepEdits
		}
	}
	s.keepOn, s.keepLoaded = on, true
	return on
}

// KeepSettingReads is how many times the setting has been read from the
// database. It is the number the write path is held to.
func (s *Store) KeepSettingReads() uint64 {
	s.keepMu.Lock()
	defer s.keepMu.Unlock()
	return s.keepReads
}

// mayKeepVersion is the whole rule, in one place: may this message carry the
// wording it had before its current text?
//
// It is strict on purpose. Protection is compared rather than tested for
// truthiness, and only a positive "allowed" from Telegram counts - "unknown" is
// not permission, and a row written before the answer existed keeps no history
// until one arrives. A timed message is the other person's timer, an auto-delete
// message is the same thing a different way, a deleted message is one they took
// back, and a hidden edit is one the server chose not to announce. Keeping the
// older wording in any of those is keeping something that was not ours to keep.
func mayKeepVersion(m Message) bool {
	if m.Deleted || m.TTL > 0 || m.AutoDelete {
		return false
	}
	if m.EditHide != nil && *m.EditHide {
		return false
	}
	return m.Noforwards == ProtectionAllowed
}

// MayKeepVersion is the rule with the setting in front of it, which is the only
// form any caller should ask. Every path that records a version, drops one, or
// answers with one goes through this, so a path added later has one thing to
// call rather than a rule to remember.
func (s *Store) MayKeepVersion(m Message) bool {
	return s.keepEditsOn() && mayKeepVersion(m)
}

// execer is what dropEditHistory needs, so the same one-liner serves a
// transaction and a connection. (*sql.Conn spells its method ExecContext.)
type execer interface {
	exec(query string, args ...any) error
}

type txExec struct{ tx *sql.Tx }

func (e txExec) exec(query string, args ...any) error {
	_, err := e.tx.Exec(query, args...)
	return err
}

type connExec struct {
	conn *sql.Conn
	ctx  context.Context
}

func (e connExec) exec(query string, args ...any) error {
	_, err := e.conn.ExecContext(e.ctx, query, args...)
	return err
}

// dropEditHistory clears the list and the single previous version beside it for
// one row. It runs whether or not there is anything there: the point is that the
// row ends up without a version, and a check that only fires on a non-empty list
// is how a row with prev_text and no list survived a refusal.
func dropEditHistory(db execer, peerKey string, msgID int) error {
	return db.exec(`UPDATE messages SET edit_history = '', prev_text = '', prev_ts = 0
		WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID)
}

// PurgeEditHistory drops every version list this store holds, and the single
// previous version kept beside it.
//
// It is what turning "keep edits" off runs: a retention setting that is turned
// off must not leave behind what it collected, and the row must not keep the
// older wording in prev_text either, which is the same text in a different
// column.
// purgeAttempts and purgeBackoff bound the retry below. A switch that refuses to
// switch is not acceptable: the person clicks it once, sees an error, and no
// longer knows whether their edit history is being kept. So this retries rather
// than reporting the first busy lock.
const (
	purgeAttempts = 6
	purgeBackoff  = 50 * time.Millisecond
)

// PurgeEditHistory drops every version list this store holds, and the single
// previous version kept beside it. It retries a write that loses to another
// writer, because it runs from the switch being turned off and a failure there
// leaves a retention setting that says one thing and data that says another.
func (s *Store) PurgeEditHistory() error {
	var err error
	for attempt := 1; attempt <= purgeAttempts; attempt++ {
		if _, err = s.db.Exec(`UPDATE messages SET edit_history = '', prev_text = '', prev_ts = 0
			WHERE edit_history != '' OR prev_text != '' OR prev_ts != 0`); err == nil {
			return nil
		}
		if !IsBusy(err) {
			return err
		}
		if attempt < purgeAttempts {
			time.Sleep(purgeBackoff * time.Duration(attempt))
		}
	}
	return fmt.Errorf("drop every kept version, after %d attempts: %w", purgeAttempts, err)
}
