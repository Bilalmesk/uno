package tg

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
	"uno/internal/remote/calls"
)

func (m *Manager) SupportGeneration() uint64 { return m.support.Generation() }

func (m *Manager) RecordSupport(generation uint64, op diag.SupportOperation, peer string, bytes int64, elapsed time.Duration, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	var wait *WaitError
	outcome := diag.SupportUnknown
	switch {
	case err == nil:
		outcome = diag.SupportOK
	case errors.Is(err, ErrUploadOffline):
		outcome = diag.SupportOffline
	case errors.Is(err, context.DeadlineExceeded):
		outcome = diag.SupportTimeout
	case errors.As(err, &wait), tgerr.Is(err, "FLOOD", "FLOOD_WAIT"):
		outcome = diag.SupportLimited
	case tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID"):
		outcome = diag.SupportReference
	default:
		if _, ok := tgerr.As(err); ok {
			outcome = diag.SupportRefused
		}
	}
	errText := ""
	if err != nil {
		errText = err.Error()
	}
	// The code and name are kept only when diag's allowlist names them; they
	// ride next to the redacted text so a known refusal is countable and an
	// unknown one still carries its reason.
	var code int
	var name string
	if rpc, ok := tgerr.As(err); ok && rpc != nil {
		code, name = rpc.Code, rpc.Type
	}
	m.support.Record(generation, op, outcome, m.chatPseudonym(peer), bytes, elapsed, errText, code, name)
}

func (m *Manager) SupportOperations() diag.SupportSnapshot { return m.support.Snapshot() }

// SupportCalls is the bounded call summary for this manager's support paste.
func (m *Manager) SupportCalls() diag.CallSnapshot { return m.callSupport.Snapshot() }

// SupportCallsGeneration is the authorization the call summary belongs to.
func (m *Manager) SupportCallsGeneration() uint64 { return m.callSupport.Generation() }

// RecordCallSupport stores a call summary against the generation it started
// under. A former authorization's late completion is dropped there.
func (m *Manager) RecordCallSupport(generation uint64, s diag.CallSnapshot) {
	m.callSupport.Record(generation, s)
}

// callSummarizer binds one call's milestones to the authorization that started
// it, so a call that finishes after a new sign-in cannot write into the report
// of the session a person is now in.
func (m *Manager) callSummarizer() func(calls.Summary) {
	generation := m.callSupport.Generation()
	return func(s calls.Summary) {
		m.callSupport.Record(generation, diag.CallSnapshot{
			Connections: s.Connections, TurnOffered: s.TurnOffered, TurnUsable: s.TurnUsable,
			Reflectors: s.Reflectors, RelayAvailable: s.RelayAvailable,
			ICE: s.ICE, DTLS: s.DTLS, Stage: s.Stage,
		})
	}
}

// chatPseudonym is eight hex characters of a salted hash of the peer key. It
// correlates two failures in the same chat inside one report, and it names
// nothing outside this install: the salt never leaves the store.
func (m *Manager) chatPseudonym(peer string) string {
	if peer == "" {
		return ""
	}
	salt, err := m.supportSalt()
	if err != nil {
		return ""
	}
	mac := hmac.New(sha256.New, salt)
	mac.Write([]byte(peer))
	return hex.EncodeToString(mac.Sum(nil))[:8]
}

// supportSalt reads the install's pseudonym salt, making one on first use.
func (m *Manager) supportSalt() ([]byte, error) {
	const key = "support:pseudonym-salt"
	if raw, ok := m.st.GetKV(key); ok && raw != "" {
		if salt, err := hex.DecodeString(raw); err == nil && len(salt) >= 16 {
			return salt, nil
		}
	}
	salt := make([]byte, 32)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	if err := m.st.PutKV(key, hex.EncodeToString(salt)); err != nil {
		return nil, err
	}
	return salt, nil
}
