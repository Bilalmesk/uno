package tg

import (
	"context"
	"errors"
	"time"

	"github.com/gotd/td/telegram/auth/qrlogin"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
	"rsc.io/qr"
)

func containsLoginUpdate(batch tg.UpdatesClass) bool {
	var list []tg.UpdateClass
	switch u := batch.(type) {
	case *tg.UpdateShort:
		_, ok := u.Update.(*tg.UpdateLoginToken)
		return ok
	case *tg.Updates:
		list = u.Updates
	case *tg.UpdatesCombined:
		list = u.Updates
	}
	for _, update := range list {
		if _, ok := update.(*tg.UpdateLoginToken); ok {
			return true
		}
	}
	return false
}

// QRImage is a short-lived sign-in credential. Return it only to the
// requesting window, never in Status, events, diagnostics or the disk cache.
type QRImage struct {
	PNG     []byte `json:"png"`
	Expires int64  `json:"expires"`
}

var errQRLogin = errors.New("could not create a sign-in code")

func loginImage(token qrlogin.Token) (*QRImage, error) {
	if token.Empty() || !token.Expires().After(time.Now()) {
		return nil, errQRLogin
	}
	// The direct PNG encoder includes the four-module quiet zone and
	// scales each module. Code.Image().At in v0.2.0 uses unscaled indices.
	code, err := qr.Encode(token.URL(), qr.M)
	if err != nil {
		return nil, errQRLogin
	}
	return &QRImage{PNG: code.PNG(), Expires: token.Expires().Unix()}, nil
}

// A migration must import the exact token from the export response. A
// second export here could replace it before the DC switch completes.
func resolveLoginToken(ctx context.Context, result qrlogin.ExportResult,
	migrate func(context.Context, int) error,
	importToken func(context.Context, []byte) (tg.AuthLoginTokenClass, error),
) (*QRImage, *tg.AuthAuthorization, error) {
	if move := result.MigrateTo; move != nil {
		if move.DCID <= 0 || len(move.Token) == 0 {
			return nil, nil, errQRLogin
		}
		if err := migrate(ctx, move.DCID); err != nil {
			return nil, nil, err
		}
		reply, err := importToken(ctx, move.Token)
		if err != nil {
			return nil, nil, err
		}
		success, ok := reply.(*tg.AuthLoginTokenSuccess)
		if !ok || success == nil {
			return nil, nil, errQRLogin
		}
		authz, ok := success.Authorization.(*tg.AuthAuthorization)
		if !ok || authz == nil {
			return nil, nil, errQRLogin
		}
		return nil, authz, nil
	}
	if result.Authorization != nil {
		return nil, result.Authorization, nil
	}
	image, err := loginImage(result.Token)
	return image, nil, err
}

// QRLogin performs one export per explicit start, expiry or approval signal.
// There is no poller left running when the user returns to phone login.
func (m *Manager) QRLogin(ctx context.Context) (*QRImage, error) {
	if !m.credentialsMu.TryLock() {
		return nil, errQRLogin
	}
	defer m.credentialsMu.Unlock()
	m.mu.Lock()
	client, run := m.client, m.runContext
	allowed := m.state == StateNeedPhone && m.self == nil && m.logoutCleanup == 0
	m.mu.Unlock()
	if !allowed || client == nil || run == nil || run.Err() != nil {
		return nil, errQRLogin
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(run, cancel)
	defer stop()
	result, err := client.QR().ExportResult(ctx)
	var image *QRImage
	var authz *tg.AuthAuthorization
	if err == nil {
		image, authz, err = resolveLoginToken(ctx, result, client.MigrateTo, client.API().AuthImportLoginToken)
	}
	m.mu.Lock()
	current := m.client == client && m.runContext == run && m.state == StateNeedPhone && m.self == nil && m.logoutCleanup == 0
	m.mu.Unlock()
	if !current || ctx.Err() != nil || run.Err() != nil {
		return nil, errQRLogin
	}
	if err != nil {
		if isPasswordNeeded(err) {
			m.loadPasswordHint(ctx)
			m.setState(StateNeedPassword, "")
			return nil, nil
		}
		if wait, ok := tgerr.AsFloodWait(err); ok {
			return nil, &WaitError{D: wait}
		}
		return nil, errQRLogin
	}
	if authz != nil {
		return nil, m.finishLogin(ctx, authz)
	}
	return image, nil
}
