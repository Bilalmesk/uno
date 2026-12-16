//go:build windows

package nativeexport

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestWindowsAutoExportPinsLocalAncestorsAndRejectsJunctions(t *testing.T) {
	dir := t.TempDir()
	chosen := filepath.Join(dir, "picked")
	if err := os.Mkdir(chosen, 0700); err != nil {
		t.Fatal(err)
	}
	release, err := lockDownloadDir(chosen)
	if err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "moved")
	if err := os.Rename(chosen, other); err == nil {
		release()
		t.Fatal("a directory in active use could be renamed")
	}
	release()
	if err := os.Rename(chosen, other); err != nil {
		t.Fatalf("release did not close our handles: %v", err)
	}
	junction := filepath.Join(dir, DefaultDownloadFolder)
	out, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, other).CombinedOutput()
	if err != nil {
		t.Fatalf("cannot create disposable NTFS junction: %v %s", err, out)
	}
	if cleanup, err := lockDownloadDir(junction); err == nil {
		cleanup()
		t.Fatal("accepted a junction as an automatic download destination")
	}
}
