package tg

import (
	"context"
	"fmt"
	"log"
	"strings"

	"github.com/gotd/log"
)

// gotdLogger sends gotd's own records to the same log the rest of the core
// writes to. gotd logs nothing by default, so a failed start used to leave an
// almost empty log and nothing to read afterwards.
type gotdLogger struct{}

// Enabled keeps gotd's debug chatter out: the errors and warnings are what a
// support log needs.
func (gotdLogger) Enabled(_ context.Context, level log.Level) bool {
	return level >= log.WarnLevel
}

func (gotdLogger) Log(_ context.Context, level log.Level, msg string, attrs ...log.Attr) {
	if len(attrs) == 0 {
		log.Printf("gotd %s: %s", level, msg)
		return
	}
	parts := make([]string, 0, len(attrs))
	for _, a := range attrs {
		parts = append(parts, fmt.Sprintf("%v=%v", a.Key, a.Value))
	}
	log.Printf("gotd %s: %s (%s)", level, msg, strings.Join(parts, " "))
}
