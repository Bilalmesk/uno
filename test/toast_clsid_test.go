package test

// The toast activator's class id is written down in two places by hand: the
// constant the shell registers, and the WiX define the shortcuts and the
// LocalServer32 key are built from. If they differ, a toast clicked after the
// app has exited activates nothing: COM looks for a class object nobody
// registered, the app does not start, and nothing fails anywhere.
//
// The check that used to stand in for this was the constant being 36 characters
// long, which a wrong GUID passes. This is the test that compares the values.

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

func TestTheToastActivatorClassIdIsTheSameEverywhere(t *testing.T) {
	root := ".."
	rust, err := os.ReadFile(filepath.Join(root, "shell", "src", "toast_activation.rs"))
	if err != nil {
		t.Fatalf("read the activator: %v", err)
	}
	wxs, err := os.ReadFile(filepath.Join(root, "packaging", "uno.wxs"))
	if err != nil {
		t.Fatalf("read the installer: %v", err)
	}

	guid := `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`
	declared := regexp.MustCompile(`(?m)^pub const CLSID_TEXT: &str = "(` + guid + `)";`).FindSubmatch(rust)
	if declared == nil {
		t.Fatal("shell/src/toast_activation.rs no longer declares CLSID_TEXT as one class id")
	}
	want := string(declared[1])

	// One spelling in the installer, and every use goes through it.
	define := regexp.MustCompile(`(?m)<\?define ToastClsid = "(` + guid + `)" \?>`).FindSubmatch(wxs)
	if define == nil {
		t.Fatal("packaging/uno.wxs no longer defines ToastClsid")
	}
	if got := string(define[1]); got != want {
		t.Fatalf("the installer's class id is %s, the shell registers %s", got, want)
	}
	if n := len(regexp.MustCompile(want).FindAll(wxs, -1)); n != 1 {
		t.Fatalf("packaging/uno.wxs spells this class id %d times; it must spell it once, in the define", n)
	}
	// Both shortcuts and the LocalServer32 key have to come from that define,
	// or one of them can drift while the define stays right.
	uses := len(regexp.MustCompile(`\$\(var\.ToastClsid\)`).FindAll(wxs, -1))
	if uses != 3 {
		t.Fatalf("the installer uses the define %d times, want 3 (two shortcuts and LocalServer32)", uses)
	}

	// And the shell spells it once: the GUID is parsed from that text, not
	// written again beside it.
	if n := len(regexp.MustCompile(want).FindAll(rust, -1)); n != 1 {
		t.Fatalf("shell/src/toast_activation.rs spells this class id %d times; it must spell it once", n)
	}
}
