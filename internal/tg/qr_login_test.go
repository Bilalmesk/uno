package tg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"testing"
	"time"

	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/telegram/auth/qrlogin"
	"github.com/gotd/td/tg"
)

func TestLoginQRImageIsLocalAndExpires(t *testing.T) {
	expires := int(time.Now().Add(time.Minute).Unix())
	token := qrlogin.NewToken([]byte("synthetic-login-token"), expires)
	image, authz, err := resolveLoginToken(t.Context(), qrlogin.ExportResult{Token: token}, nil, nil)
	if err != nil || authz != nil || image == nil || image.Expires != int64(expires) {
		t.Fatal("expected a time-limited image only")
	}
	decoded, err := png.Decode(bytes.NewReader(image.PNG))
	if err != nil || decoded.Bounds().Dx() != decoded.Bounds().Dy() || decoded.Bounds().Dx() < 100 {
		t.Fatal("expected a square QR PNG")
	}
	// Four white modules around the code, then a dark finder at each
	// upper corner. Detect a tiny unscaled pattern on a large blank canvas.
	width := decoded.Bounds().Dx()
	for x, dark := range map[int]bool{0: false, 31: false, 32: true, width - 33: true, width - 32: false} {
		r, _, _, _ := decoded.At(x, 32).RGBA()
		if (r == 0) != dark {
			t.Fatal("invalid QR scaling or quiet zone")
		}
	}
	wire, err := json.Marshal(image)
	if err != nil || bytes.Contains(wire, []byte(token.String())) || bytes.Contains(wire, []byte("tg://")) {
		t.Fatal("raw login credential in JSON")
	}
	for _, bad := range []qrlogin.Token{qrlogin.NewToken(nil, expires), qrlogin.NewToken([]byte("expired"), 1)} {
		if img, err := loginImage(bad); img != nil || !errors.Is(err, errQRLogin) {
			t.Fatal("returned an empty or expired credential")
		}
	}
}

func TestLoginQRApprovalAndMigration(t *testing.T) {
	want := &tg.AuthAuthorization{User: &tg.User{ID: 17}}
	image, got, err := resolveLoginToken(t.Context(), qrlogin.ExportResult{Authorization: want}, nil, nil)
	if err != nil || image != nil || got != want {
		t.Fatal("immediate approval was lost")
	}
	move := qrlogin.ExportResult{MigrateTo: &tg.AuthLoginTokenMigrateTo{DCID: 4, Token: []byte("fixture")}}
	for _, failure := range []error{nil, auth.ErrPasswordAuthNeeded, context.Canceled} {
		migrated := false
		imported := false
		image, got, err = resolveLoginToken(t.Context(), move, func(ctx context.Context, dc int) error {
			if dc != 4 || migrated {
				t.Fatal("unexpected migration")
			}
			migrated = true
			if failure == context.Canceled {
				return failure
			}
			return nil
		}, func(ctx context.Context, token []byte) (tg.AuthLoginTokenClass, error) {
			if !migrated || imported || string(token) != "fixture" {
				t.Fatal("unexpected import")
			}
			imported = true
			return &tg.AuthLoginTokenSuccess{Authorization: want}, failure
		})
		if !migrated || imported != (failure != context.Canceled) || image != nil || !errors.Is(err, failure) ||
			(failure == nil && got != want) || (failure != nil && got != nil) {
			t.Fatal("invalid migration outcome")
		}
	}
}

func TestLoginQRWakeupBeforeProfileVerification(t *testing.T) {
	m := &Manager{state: StateNeedPhone, hub: NewHub(), verifyAccount: func(int64) error { t.Fatal("unexpected verification"); return nil }}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	login := &tg.UpdateLoginToken{}
	for _, batch := range []tg.UpdatesClass{
		&tg.UpdateShort{Update: login},
		&tg.Updates{Updates: []tg.UpdateClass{&tg.UpdateConfig{}, login}},
		&tg.UpdatesCombined{Updates: []tg.UpdateClass{login, login}},
	} {
		if err := m.handleRawUpdates(t.Context(), batch); err != nil {
			t.Fatal(err)
		}
		select {
		case event := <-events:
			if event.Type != "qr_refresh" || event.Data != (struct{}{}) {
				t.Fatal("only an empty wakeup is permitted")
			}
		default:
			t.Fatal("no approval wakeup")
		}
	}
	if err := m.handleRawUpdates(t.Context(), &tg.UpdateShort{Update: &tg.UpdateConfig{}}); err != nil {
		t.Fatal(err)
	}
	m.state = StateReady
	if err := m.handleRawUpdates(t.Context(), &tg.UpdateShort{Update: login}); err != nil {
		t.Fatal(err)
	}
	if len(events) != 0 || m.profileVerified.Load() {
		t.Fatal("duplicate or out-of-scope update")
	}
}
