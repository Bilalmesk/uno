package tg

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
)

func attachmentBasename(name string) string {
	// Native and browser callers may have supplied either path syntax.
	if i := strings.LastIndexAny(name, "/\\"); i >= 0 {
		name = name[i+1:]
	}
	if len(name) >= 2 && name[1] == ':' &&
		(name[0] >= 'A' && name[0] <= 'Z' || name[0] >= 'a' && name[0] <= 'z') {
		name = name[2:]
	}
	if name == "." || name == ".." || strings.TrimSpace(name) == "" || strings.ContainsAny(name, "\x00\r\n") {
		return "file"
	}
	return name
}

func uploadStagedAttachment(ctx context.Context, up *uploader.Uploader, stagedPath, name string) (_ tg.InputFileClass, err error) {
	// The local staging path is anonymous. FromPath would use the temporary
	// basename for Telegram's InputFile, losing the selected photo's extension.
	f, err := os.Open(stagedPath)
	if err != nil {
		return nil, fmt.Errorf("open staged attachment: %w", err)
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	info, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat staged attachment: %w", err)
	}
	return up.Upload(ctx, uploader.NewUpload(name, f, info.Size()))
}
