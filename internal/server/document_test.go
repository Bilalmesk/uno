package server

import "testing"

func TestDocumentOpenConsent(t *testing.T) {
	for _, s := range []string{"file.apk", "invoice.pdf.EXE", "file.bat", "file.msi", "file.ps1", "file.js", "file.vbs", "file.cmd", "file.scr", "file.lnk", "unknown"} {
		if !needsConsent(s) {
			t.Errorf("missing warning for %s", s)
		}
	}
	if needsConsent("notes.TXT") {
		t.Error("text should open directly")
	}
}
