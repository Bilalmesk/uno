package server

import (
	"net/http"
	"regexp"
	"runtime"

	"uno/internal/diag"
	"uno/internal/tg"
)

type supportCounts struct {
	Dialogs int `json:"dialogs"`
	Peers   int `json:"peers"`
}

type supportReport struct {
	Schema     int                  `json:"schema"`
	Version    string               `json:"version"`
	Revision   string               `json:"revision"`
	Build      string               `json:"build"`
	Platform   string               `json:"platform"`
	Connection string               `json:"connection"`
	Counts     *supportCounts       `json:"counts"`
	Operations diag.SupportSnapshot `json:"operations"`
	// Calls is the last call's bounded summary: what Telegram offered, whether
	// a relay was usable, how far the transport got and where it stopped. It is
	// typed and manager-owned, not the process-wide log ring.
	Calls diag.CallSnapshot `json:"calls"`
	// Journal is how the local database writes its journal: "wal" when
	// write-ahead logging took, "rollback" when SQLite refused it. It is in the
	// report because rollback mode is the difference between a write that waits
	// and a write that fails, and nothing else in the app could say which one a
	// person is in.
	Journal string `json:"journal"`
}

var (
	supportVersion  = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$`)
	supportRevision = regexp.MustCompile(`^[0-9a-f]{7,40}$`)
)

func safeSupportBuild(value string, shape *regexp.Regexp) string {
	if len(value) <= 40 && shape.MatchString(value) {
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

// handleSupportReport returns only the support-copy DTO for this manager. The
// separately opted-in local log is not part of this report.
func (s *Server) handleSupportReport(w http.ResponseWriter, r *http.Request) {
	revision := safeSupportBuild(Commit, supportRevision)
	build := "revision"
	if revision == "unknown" {
		build = "development"
	}
	platform := runtime.GOOS
	switch platform {
	case "windows", "linux", "darwin", "freebsd":
	default:
		platform = "unknown"
	}
	out := supportReport{
		Schema: 1, Version: safeSupportBuild(Version, supportVersion), Revision: revision,
		Build: build, Platform: platform, Connection: supportConnection(s.mgr.Status().State),
		Operations: s.mgr.SupportOperations(),
		Calls:      s.mgr.SupportCalls(),
		Journal:    s.st.JournalMode(),
	}
	if dialogs, peers, err := s.st.SupportCounts(r.Context(), diag.SupportLimit); err == nil {
		out.Counts = &supportCounts{Dialogs: dialogs, Peers: peers}
	}
	writeJSON(w, http.StatusOK, out)
}
