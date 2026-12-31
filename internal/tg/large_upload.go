package tg

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Attachment sizes are bytes, not decimal "GB" or the 2-GiB/4-GiB powers of two.
// Telegram counts 512 KiB parts. The hard ceiling bounds disk and IPC work even
// if a newer API starts advertising higher values.
const (
	SingleRequestUploadLimit int64 = 64 << 20
	MaxLargeUploadParts      int64 = 8000
	MaxLargeUploadSize             = MaxLargeUploadParts * int64(uploader.MaximumPartSize)
)

var ErrLargeUploadUnverified = errors.New("Could not verify Telegram’s upload limit for this account.")
var ErrLargeUploadChanged = errors.New("This upload no longer belongs to the signed-in Telegram account.")

type UploadSizeLimit struct{ Bytes int64 }

func (e *UploadSizeLimit) Error() string { return "The file exceeds this account’s upload limit." }

type uploadLimitsAPI interface {
	UsersGetUsers(context.Context, []tg.InputUserClass) ([]tg.UserClass, error)
	HelpGetAppConfig(context.Context, int) (tg.HelpAppConfigClass, error)
}

// A grant pins the exact client, self ID and destination; the renderer never
// supplies entitlement or a filesystem path. It is not durable across runs.
type LargeUpload struct {
	manager *Manager
	client  *telegram.Client
	account int64
	target  tg.InputPeerClass
	peer    string
	size    int64
}

func (g *LargeUpload) Current() bool {
	g.manager.mu.Lock()
	defer g.manager.mu.Unlock()
	return g.manager.isMyProfileLocked(g.client, g.account)
}

func verifyLargeUpload(ctx context.Context, api uploadLimitsAPI, id, size int64, current func() bool) error {
	if !current() {
		return ErrLargeUploadChanged
	}
	if ctx.Err() != nil {
		return ErrLargeUploadUnverified
	}
	self, err := api.UsersGetUsers(ctx, []tg.InputUserClass{&tg.InputUserSelf{}})
	if !current() {
		return ErrLargeUploadChanged
	}
	if ctx.Err() != nil {
		return ErrLargeUploadUnverified
	}
	if err != nil || len(self) != 1 {
		return ErrLargeUploadUnverified
	}
	user, ok := self[0].(*tg.User)
	if !ok || user == nil || user.ID != id || !user.Self || user.Min || user.Deleted || user.Bot {
		return ErrLargeUploadUnverified
	}
	cfg, err := api.HelpGetAppConfig(ctx, 0)
	if !current() {
		return ErrLargeUploadChanged
	}
	if ctx.Err() != nil {
		return ErrLargeUploadUnverified
	}
	if err != nil {
		return ErrLargeUploadUnverified
	}
	key := "upload_max_fileparts_default"
	if user.Premium {
		key = "upload_max_fileparts_premium"
	}
	limit, ok := telegramUploadLimit(cfg, key)
	if !ok {
		return ErrLargeUploadUnverified
	}
	if size > limit {
		return &UploadSizeLimit{Bytes: limit}
	}
	return nil
}

func telegramUploadLimit(cfg tg.HelpAppConfigClass, key string) (int64, bool) {
	app, ok := cfg.(*tg.HelpAppConfig)
	if !ok || app == nil {
		return 0, false
	}
	values, ok := app.Config.(*tg.JSONObject)
	if !ok || values == nil {
		return 0, false
	}
	const maxConfigParts = 1<<31 - 1 // the API part count is a positive int32
	var limit int64
	for _, member := range values.Value {
		if member.Key != key {
			continue
		}
		n, ok := member.Value.(*tg.JSONNumber)
		// Check the range before converting to an integer. Unknown, malformed,
		// fractional or duplicate keys never grant a larger upload.
		if limit != 0 || !ok || n == nil || !(n.Value >= 1 && n.Value <= maxConfigParts) ||
			n.Value != float64(int64(n.Value)) {
			return 0, false
		}
		limit = min(int64(n.Value), MaxLargeUploadParts) * int64(uploader.MaximumPartSize)
	}
	return limit, limit != 0
}

func (m *Manager) AuthorizeLargeUpload(ctx context.Context, peer string, size int64) (*LargeUpload, error) {
	if size > MaxLargeUploadSize {
		return nil, &UploadSizeLimit{Bytes: MaxLargeUploadSize}
	}
	if size <= SingleRequestUploadLimit {
		return nil, ErrLargeUploadUnverified
	}
	m.mu.Lock()
	client := m.client
	var id int64
	if m.self != nil {
		id = m.self.ID
	}
	ready := client != nil && id > 0 && m.isMyProfileLocked(client, id)
	m.mu.Unlock()
	if !ready {
		return nil, ErrUploadOffline
	}
	if err := m.currentUploadWait(client); err != nil {
		return nil, err
	}
	grant := &LargeUpload{manager: m, client: client, account: id, peer: peer, size: size}
	ip, err := m.outgoingPeer(peer)
	if err != nil {
		return nil, fmt.Errorf("%w: unknown upload chat", ErrUploadNotSubmitted)
	}
	grant.target = ip
	if err := verifyLargeUpload(ctx, client.API(), id, size, grant.Current); err != nil {
		return nil, err
	}
	return grant, nil
}

// Send reads the private stage as a document. Recheck Telegram's current
// subscription and limit before opening the upload pool: the account may
// have downgraded or disconnected while the window copied the file locally.
func (g *LargeUpload) Send(ctx context.Context, source *os.File, name, mime, caption string, silent bool) (store.Message, error) {
	checkCtx, stop := context.WithTimeout(ctx, 15*time.Second)
	err := verifyLargeUpload(checkCtx, g.client.API(), g.account, g.size, g.Current)
	stop()
	if err != nil {
		return store.Message{}, err
	}
	return g.manager.sendFile(ctx, fileSend{
		client: g.client, target: g.target, peer: g.peer, source: source, name: name, mime: mime, caption: caption,
		allowed: g.Current, size: g.size, document: true, silent: silent,
	})
}

type uploadWaitState struct {
	client *telegram.Client
	until  time.Time
}

func (m *Manager) currentUploadWait(client *telegram.Client) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.uploadWait.client == client && time.Until(m.uploadWait.until) > 0 {
		return fmt.Errorf("%w: %w", ErrUploadNotSubmitted, &WaitError{D: time.Until(m.uploadWait.until)})
	}
	return nil
}

func (m *Manager) noteUploadWait(client *telegram.Client, err error) error {
	if wait, ok := tgerr.AsFloodWait(err); ok && wait > 0 {
		until := time.Now().Add(wait)
		m.mu.Lock()
		if m.client == client && (m.uploadWait.client != client || m.uploadWait.until.Before(until)) {
			m.uploadWait = uploadWaitState{client: client, until: until}
		}
		m.mu.Unlock()
		return &WaitError{D: wait}
	}
	return err
}

func openUpload(path string, expected int64) (*os.File, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	size, err := uploadFileSize(f, expected)
	if err != nil {
		_ = f.Close()
		return nil, 0, err
	}
	return f, size, nil
}

func uploadFileSize(f *os.File, expected int64) (int64, error) {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || (expected > 0 && info.Size() != expected) {
		return 0, errors.New("the selected file is empty, incomplete, or unreadable")
	}
	return info.Size(), nil
}
