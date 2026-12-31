package tg

import (
	"bytes"
	"log"
	"strings"
	"testing"

	gotdlog "github.com/gotd/log"
	"uno/internal/diag"
)

func TestDirectGotdLogHonorsThreshold(t *testing.T) {
	defer diag.SetLevel(diag.Current())
	defer log.SetOutput(log.Writer())
	var output bytes.Buffer
	log.SetOutput(&output)
	logger := gotdLogger{}
	for _, level := range []diag.Level{diag.LevelError, diag.LevelWarn, diag.LevelInfo, diag.LevelDebug} {
		diag.SetLevel(level)
		for i, severity := range []gotdlog.Level{gotdlog.LevelError, gotdlog.LevelWarn, gotdlog.LevelInfo, gotdlog.LevelDebug} {
			output.Reset()
			logger.Log(t.Context(), severity, "sample")
			if strings.Contains(output.String(), "sample") != (i <= int(level)) {
				t.Fatalf("threshold %v severity %v: %q", level, severity, output.String())
			}
		}
	}
}
