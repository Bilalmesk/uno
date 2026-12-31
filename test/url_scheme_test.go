package test

// A registered URL protocol is the whole of "clicking a Telegram link opens
// Uno". Three things have to line up, and none of them fails loudly when it
// does not:
//
// 1. the installer writes HKCU\Software\Classes\tg with a "URL Protocol" value
//    and a shell\open\command that runs the shell with the link;
// 2. that command quotes both the executable and %1, because a link with a
//    space in it would otherwise arrive as two arguments;
// 3. the component is referenced by a feature, or the MSI builds it and never
//    installs it.
//
// The shell side is proven by the Rust tests in shell/src/url_scheme.rs, which
// run where the shell compiles. This is the half that can be checked anywhere.

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestTheInstallerRegistersTheTelegramUrlScheme(t *testing.T) {
	wxs, err := os.ReadFile(filepath.Join("..", "packaging", "uno.wxs"))
	if err != nil {
		t.Fatalf("read the installer: %v", err)
	}
	installer := string(wxs)

	component := regexp.MustCompile(`(?s)<Component Id="UrlScheme".*?</Component>`).FindString(installer)
	if component == "" {
		t.Fatal("packaging/uno.wxs has no UrlScheme component, so a tg:// link opens nothing")
	}

	// The key itself, spelled once.
	if !strings.Contains(component, `Key="Software\Classes\tg"`) {
		t.Fatal(`the UrlScheme component does not write Software\Classes\tg`)
	}
	// Without "URL Protocol" Windows treats the key as an ordinary file
	// association and never offers it as a handler for a tg:// link.
	if !regexp.MustCompile(`Name="URL Protocol"`).MatchString(component) {
		t.Fatal(`the tg key has no "URL Protocol" value`)
	}
	command := regexp.MustCompile(`(?s)Key="shell\\open\\command">.*?Value="([^"]*)"`).FindStringSubmatch(component)
	if command == nil {
		t.Fatal("the tg key has no shell\\open\\command")
	}
	got := command[1]
	// Both quotes matter: the executable path contains spaces once installed
	// under a user whose folder is "C:\Users\First Last", and the link can
	// contain one too.
	if !strings.Contains(got, "&quot;[INSTALLFOLDER]uno-shell.exe&quot;") {
		t.Fatalf("the command does not quote the executable: %s", got)
	}
	if !strings.Contains(got, "&quot;%1&quot;") {
		t.Fatalf("the command does not quote the link: %s", got)
	}

	// Built and never installed is the failure this line prevents.
	if !regexp.MustCompile(`<ComponentRef Id="UrlScheme" />`).MatchString(installer) {
		t.Fatal("the UrlScheme component is not referenced by any feature")
	}

	// One scheme, not two: uno:// is the origin the app serves its own pages
	// from, and registering it would hand every internal page load to Windows.
	if strings.Contains(installer, `Key="Software\Classes\uno"`) {
		t.Fatal("the installer registers uno://, which is the app's own page origin")
	}
}

// The scheme the shell accepts and the scheme the installer registers are two
// hand-written strings, and a mismatch means Windows starts Uno with an
// argument it ignores: the app opens, no chat does.
func TestTheShellAcceptsTheSchemeTheInstallerRegisters(t *testing.T) {
	rust, err := os.ReadFile(filepath.Join("..", "shell", "src", "url_scheme.rs"))
	if err != nil {
		t.Fatalf("read the url scheme module: %v", err)
	}
	declared := regexp.MustCompile(`(?m)^pub const SCHEME: &str = "([a-z]+)";`).FindSubmatch(rust)
	if declared == nil {
		t.Fatal("shell/src/url_scheme.rs no longer declares SCHEME as one bare scheme")
	}
	scheme := string(declared[1])
	wxs, err := os.ReadFile(filepath.Join("..", "packaging", "uno.wxs"))
	if err != nil {
		t.Fatalf("read the installer: %v", err)
	}
	if !strings.Contains(string(wxs), `Key="Software\Classes\`+scheme+`"`) {
		t.Fatalf("the shell accepts %s:// and the installer does not register it", scheme)
	}
}
