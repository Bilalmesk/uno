package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type mockLogoutAccount struct {
	status           tg.Status
	remoteErr        error
	retryErr         error
	logouts, retries int
}

func (m *mockLogoutAccount) Logout(context.Context) error {
	m.logouts++
	return m.remoteErr
}

func (m *mockLogoutAccount) RetryLogoutCleanup(context.Context) error {
	m.retries++
	return m.retryErr
}

func (m *mockLogoutAccount) Status() tg.Status { return m.status }

func TestLogoutInvalidatesMediaAfterConfirmedSignoutEvenIfLocalCleanupFailed(t *testing.T) {
	const privatePath = "C:/private/profile/cache.db"
	account := &mockLogoutAccount{remoteErr: errors.New(privatePath)}
	invalidate := 0
	request := httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	failed := httptest.NewRecorder()
	signOutAccount(failed, request, account, func() { invalidate++ })
	if failed.Code != http.StatusBadGateway || invalidate != 0 || strings.Contains(failed.Body.String(), privatePath) {
		t.Fatal("unconfirmed logout invalidated media or exposed raw errors")
	}

	account.remoteErr = nil
	account.status = tg.Status{State: tg.StateNeedPhone, LogoutCleanupPending: true}
	partial := httptest.NewRecorder()
	signOutAccount(partial, request, account, func() { invalidate++ })
	if partial.Code != http.StatusOK || invalidate != 1 || !strings.Contains(partial.Body.String(), `"logout_cleanup_pending":true`) {
		t.Fatal("confirmed logout with failed removal did not revoke media or surface incomplete cleanup")
	}

	retry := httptest.NewRequest(http.MethodPost, "/api/auth/logout-cleanup", nil)
	account.retryErr = errors.New(privatePath)
	refused := httptest.NewRecorder()
	retryAccountLogoutCleanup(refused, retry, account)
	if refused.Code != http.StatusConflict || strings.Contains(refused.Body.String(), privatePath) {
		t.Fatal("a refused local retry exposed raw errors")
	}

	account.retryErr = nil
	account.status.LogoutCleanupPending = false
	clean := httptest.NewRecorder()
	retryAccountLogoutCleanup(clean, retry, account)
	if clean.Code != http.StatusOK || strings.Contains(clean.Body.String(), "logout_cleanup_pending") ||
		account.logouts != 2 || account.retries != 2 {
		t.Fatal("local retry did not clear the pending status without another sign-out")
	}
}
