package server

import (
	"net/http"
	"regexp"
	"runtime"

	"uno/internal/diag"
	"uno/internal/tg"
)

type supportReport struct {
	Schema      int           `json:"schema"`
	Version     string        `json:"version"`
	Commit      string        `json:"commit"`
	Platform    string        `json:"platform"`
	LogLevel    string        `json:"log_level"`
	Connection  string        `json:"connection"`
	CountsReady bool          `json:"counts_ready"`
	Dialogs     int           `json:"dialogs"`
	Peers       int           `json:"peers"`
	Operations  diag.Snapshot `json:"operations"`
}

var (
	supportVersion = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$`)
	supportCommit  = regexp.MustCompile(`^[0-9a-f]{7,40}$`)
)

func supportBuildValue(value string, valid *regexp.Regexp) string {
	if len(value) <= 40 && valid.MatchString(value) {
		return value
	}
	return "unknown"
}

func supportConnection(state tg.State) string {
	switch state {
	case tg.StateReady:
		return "ready"
	case tg.StateConnecting:
		return "connecting"
	case tg.StateUnconfigured:
		return "setup_needed"
	case tg.StateNeedPhone, tg.StateNeedCode, tg.StateNeedPassword, tg.StateNeedSignup:
		return "sign_in_needed"
	case tg.StateError:
		return "unavailable"
	default:
		return "unknown"
	}
}

// handleDiagnostics returns a support-copy DTO, never raw logs, status, or
// application data. The desktop scope router selects the active manager.
func (s *Server) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	dialogs, peers, err := s.st.SupportCounts(r.Context(), diag.CountLimit)
	out := supportReport{
		Schema: 1, Version: supportBuildValue(Version, supportVersion),
		Commit: supportBuildValue(Commit, supportCommit), Platform: runtime.GOOS,
		LogLevel: diag.Current().String(), Connection: supportConnection(s.mgr.Status().State),
		CountsReady: err == nil, Operations: s.mgr.SupportOperations(),
	}
	if err == nil {
		out.Dialogs, out.Peers = dialogs, peers
	}
	writeJSON(w, http.StatusOK, out)
}
