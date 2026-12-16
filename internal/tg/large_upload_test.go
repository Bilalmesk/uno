package tg

import (
	"context"
	"errors"
	"math"
	"testing"

	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
)

func fakePartLimits(entries ...tg.JSONObjectValue) tg.HelpAppConfigClass {
	return &tg.HelpAppConfig{Config: &tg.JSONObject{Value: entries}}
}

func partLimit(name string, value float64) tg.JSONObjectValue {
	return tg.JSONObjectValue{Key: name, Value: &tg.JSONNumber{Value: value}}
}

type uploadRulesFixture struct {
	users                      []tg.UserClass
	config                     tg.HelpAppConfigClass
	userErr, configErr         error
	onLoad                     func()
	selfQueries, configQueries int
	exactSelf                  bool
}

func (a *uploadRulesFixture) UsersGetUsers(_ context.Context, users []tg.InputUserClass) ([]tg.UserClass, error) {
	a.selfQueries++
	if len(users) == 1 {
		_, a.exactSelf = users[0].(*tg.InputUserSelf)
	}
	return a.users, a.userErr
}

func (a *uploadRulesFixture) HelpGetAppConfig(_ context.Context, hash int) (tg.HelpAppConfigClass, error) {
	a.configQueries++
	if hash != 0 {
		return nil, errors.New("expected fresh settings")
	}
	if a.onLoad != nil {
		a.onLoad()
	}
	return a.config, a.configErr
}

func TestLargeUploadUsesExactSelfAndLiveLimits(t *testing.T) {
	const regular, premium = int64(2097152000), int64(4194304000)
	api := &uploadRulesFixture{config: fakePartLimits(
		partLimit("upload_max_fileparts_default", 4000),
		partLimit("upload_max_fileparts_premium", 8000),
	)}
	own := &tg.User{ID: 42, Self: true, Premium: true}
	api.users = []tg.UserClass{own}
	current := true
	validate := func(size int64) error {
		t.Helper()
		return verifyLargeUpload(context.Background(), api, 42, size, func() bool { return current })
	}
	checkLimit := func(err error, expected int64) {
		t.Helper()
		var size *UploadSizeLimit
		if !errors.As(err, &size) || size.Bytes != expected {
			t.Fatalf("limit = %#v (%v), want %d", size, err, expected)
		}
	}
	if err := validate(premium); err != nil {
		t.Fatal(err)
	}
	checkLimit(validate(premium+1), premium)
	if !api.exactSelf || api.selfQueries != 2 || api.configQueries != 2 {
		t.Fatalf("didn't re-read exact server self and config: %+v", api)
	}
	own.Premium = false
	checkLimit(validate(regular+1), regular)
	if err := validate(regular); err != nil {
		t.Fatal(err)
	}
	own.Premium = true
	own.ID = 41
	if err := validate(regular + 1); !errors.Is(err, ErrLargeUploadUnverified) {
		t.Fatalf("foreign Premium user granted limit: %v", err)
	}
	own.ID = 42
	own.Min = true
	if err := validate(regular + 1); !errors.Is(err, ErrLargeUploadUnverified) {
		t.Fatalf("partial Premium user granted limit: %v", err)
	}
	own.Min = false
	api.users = []tg.UserClass{own, &tg.User{ID: 11}}
	if err := validate(regular + 1); !errors.Is(err, ErrLargeUploadUnverified) {
		t.Fatalf("ambiguous user vector granted limit: %v", err)
	}
	api.users = []tg.UserClass{own}
	api.onLoad = func() { current = false }
	if err := validate(regular + 1); !errors.Is(err, ErrLargeUploadChanged) {
		t.Fatalf("late account change accepted: %v", err)
	}
}

func TestUploadLimitInvalidConfigNeverRaisesTheFallback(t *testing.T) {
	const key = "upload_max_fileparts_premium"
	if got, ok := telegramUploadLimit(fakePartLimits(partLimit(key, 8001)), key); !ok || got != MaxLargeUploadSize {
		t.Fatalf("future server limit was not safely capped: %d %v", got, ok)
	}
	for _, entry := range []float64{0, -1, 4000.5, float64(1 << 31), math.NaN(), math.Inf(1), math.MaxFloat64} {
		if n, ok := telegramUploadLimit(fakePartLimits(partLimit(key, entry)), key); ok || n != 0 {
			t.Errorf("invalid number %v accepted as %d", entry, n)
		}
	}
	for _, config := range []tg.HelpAppConfigClass{
		nil, &tg.HelpAppConfigNotModified{}, fakePartLimits(partLimit("upload_max_fileparts_default", 4000)),
		fakePartLimits(partLimit(key, 8000), partLimit(key, 1)),
		fakePartLimits(tg.JSONObjectValue{Key: key, Value: &tg.JSONString{Value: "8000"}}),
	} {
		if n, ok := telegramUploadLimit(config, key); ok || n != 0 {
			t.Errorf("invalid config %#v accepted as %d", config, n)
		}
	}
}

type firstLargePart struct {
	request *tg.UploadSaveBigFilePartRequest
	bytes   int
}

var errPartRecorded = errors.New("synthetic stop after inspecting part metadata")

func (f *firstLargePart) UploadSaveFilePart(context.Context, *tg.UploadSaveFilePartRequest) (bool, error) {
	return false, errors.New("large file did not use big parts")
}

func (f *firstLargePart) UploadSaveBigFilePart(_ context.Context, req *tg.UploadSaveBigFilePartRequest) (bool, error) {
	f.request = &tg.UploadSaveBigFilePartRequest{FilePart: req.FilePart, FileTotalParts: req.FileTotalParts}
	f.bytes = len(req.Bytes)
	return false, errPartRecorded
}

type virtualLargeSource struct{ produced int }

func (v *virtualLargeSource) Read(p []byte) (int, error) {
	clear(p)
	v.produced += len(p)
	return len(p), nil
}

func TestPinnedUploaderEncodesPremiumPartCountAboveSigned32Bit(t *testing.T) {
	for _, spec := range []struct {
		bytes int64
		parts int
	}{
		{2097152000, 4000}, {1 << 31, 4096}, {4194304000, 8000},
	} {
		receiver, source := &firstLargePart{}, &virtualLargeSource{}
		_, err := uploader.NewUploader(receiver).WithThreads(1).WithPartSize(uploader.MaximumPartSize).Upload(
			context.Background(), uploader.NewUpload("virtual.dat", source, spec.bytes))
		if !errors.Is(err, errPartRecorded) || receiver.request == nil || receiver.request.FilePart != 0 ||
			receiver.request.FileTotalParts != spec.parts || receiver.bytes != 512<<10 || source.produced > 1<<20 {
			t.Fatalf("size %d: req=%+v bytes=%d generated=%d err=%v", spec.bytes, receiver.request, receiver.bytes, source.produced, err)
		}
	}
}

func TestExpiredLargeUploadAuthorizationIsNotReusable(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	api := &uploadRulesFixture{
		config: fakePartLimits(partLimit("upload_max_fileparts_premium", 8000)),
		users:  []tg.UserClass{&tg.User{ID: 42, Self: true, Premium: true}},
		onLoad: cancel,
	}
	if err := verifyLargeUpload(ctx, api, 42, MaxLargeUploadSize, func() bool { return true }); !errors.Is(err, ErrLargeUploadUnverified) {
		t.Fatalf("expired entitlement query granted access: %v", err)
	}
}
