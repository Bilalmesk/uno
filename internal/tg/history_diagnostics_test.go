package tg

import (
	"bytes"
	"context"
	"log"
	"strings"
	"testing"
	"time"
)

func TestHistoryDiagnosticDistinguishesDeadlineFromRetiredView(t *testing.T) {
	if got := HistoryFailureCategory(t.Context(), errStaleLinkRead); got != "retired" {
		t.Fatalf("retired: %q", got)
	}
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	if got := HistoryFailureCategory(ctx, errStaleLinkRead); got != "deadline" {
		t.Fatalf("deadline: %q", got)
	}
}

func TestConnectionTransitionLogDoesNotEchoRawReason(t *testing.T) {
	m, _ := keepManager(t)
	const marker = "DUMMY_PRIVATE_AUTH_REASON_794"
	var logs bytes.Buffer
	writer := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(writer)
	m.setState(StateConnecting, "")
	m.setState(StateError, marker)
	out := logs.String()
	if !strings.Contains(out, "connecting -> error") || !strings.Contains(out, "has_reason=true") || strings.Contains(out, marker) {
		t.Fatalf("unsafe or missing transition diagnostic: %s", out)
	}
	if m.Status().Error != marker {
		t.Fatal("diagnostic must not change the existing UI status")
	}
}
