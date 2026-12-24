package store

import (
	"database/sql/driver"
	"fmt"
)

// Protection is what Telegram says about copying a message out, and it has
// three values rather than two on purpose.
//
// Unknown is the zero value, which is what every row written before this was
// kept is, and what a row is until Telegram has told us. It is not "allowed":
// a message nobody has asked about is exactly the one that might be protected,
// so a decision made on Unknown has to withhold. Allowed is a positive answer
// from Telegram, and only that may be treated as permission.
//
// Comparing the value is the only way to read it. It is deliberately not a
// boolean, because a boolean collapses Unknown and Protected into the same
// false and turns "we do not know" into "go ahead".
type Protection int

const (
	ProtectionUnknown Protection = iota
	ProtectionAllowed
	ProtectionProtected
)

func (p Protection) String() string {
	switch p {
	case ProtectionAllowed:
		return "allowed"
	case ProtectionProtected:
		return "protected"
	default:
		return "unknown"
	}
}

// MarshalJSON sends the state as its name, so the page compares a word it can
// read rather than a number it has to know the meaning of.
func (p Protection) MarshalJSON() ([]byte, error) {
	return []byte(`"` + p.String() + `"`), nil
}

// UnmarshalJSON accepts the name, and refuses anything it does not know rather
// than quietly becoming Unknown or, worse, Allowed.
func (p *Protection) UnmarshalJSON(b []byte) error {
	s := string(b)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		s = s[1 : len(s)-1]
	}
	switch s {
	case "unknown":
		*p = ProtectionUnknown
	case "allowed":
		*p = ProtectionAllowed
	case "protected":
		*p = ProtectionProtected
	default:
		return fmt.Errorf("unknown protection state %q", s)
	}
	return nil
}

// Scan reads the stored integer. A value outside the three states is an error
// rather than a silent clamp: it would mean something wrote a number this code
// does not understand, and guessing which state was meant is how a gate opens.
func (p *Protection) Scan(v any) error {
	var n int64
	switch t := v.(type) {
	case int64:
		n = t
	case []byte:
		if _, err := fmt.Sscanf(string(t), "%d", &n); err != nil {
			return fmt.Errorf("protection state %q is not a number", string(t))
		}
	case string:
		if _, err := fmt.Sscanf(t, "%d", &n); err != nil {
			return fmt.Errorf("protection state %q is not a number", t)
		}
	case nil:
		*p = ProtectionUnknown
		return nil
	default:
		return fmt.Errorf("protection state has unexpected type %T", v)
	}
	if n < int64(ProtectionUnknown) || n > int64(ProtectionProtected) {
		return fmt.Errorf("protection state %d is not one of unknown, allowed, protected", n)
	}
	*p = Protection(n)
	return nil
}

func (p Protection) Value() (driver.Value, error) {
	return int64(p), nil
}

// SetMessageProtection records Telegram's answer for one message, and touches
// nothing else on the row. An answer can take a round trip to get, and the row
// can move on while it is out - an edit, a reaction, a read, a new counter - so
// writing a snapshot of the whole row back would undo work that landed after
// the question was asked. It reports whether the cached row changed.
//
// The state only ever moves up: protected beats allowed beats unknown, so a
// later partial copy of the same message cannot open one Telegram protects.
func (s *Store) SetMessageProtection(peerKey string, msgID int, state Protection) (bool, error) {
	if state == ProtectionUnknown {
		return false, nil
	}
	res, err := s.db.Exec(`UPDATE messages SET noforwards = MAX(noforwards, ?) WHERE peer_key = ? AND msg_id = ?`,
		int64(state), peerKey, msgID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}
