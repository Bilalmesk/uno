# Window-close conformance probe

This test is for a disposable Windows desktop with no other Uno process. A separate APPDATA folder alone is not isolation: the shell and the quit helper share fixed names within Windows logon sessions.

The narrowly scoped draft CI job builds the base and candidate shells, copies each beside the repository's existing synthetic pipe core, and never installs Uno, logs into Telegram, or publishes a binary or screenshot. Its result is logged by case and by digest. The test-only WebView2 debugger uses a loopback port after confirming listener ownership; no runtime feature or shipping flag is added.

The fixture checks both native window-close paths, both themed choices, the saved preferences after restart, missing-renderer fallback, and the existing quit helper with either kind of dialog open. The blocked-script and retired-document cases are not evidence of a Windows renderer process crash. A baseline external quit while the old native prompt is already open is logged separately for comparison.

On a disposable Windows VM the fixture requires explicit `--execute` and `--confirm-disposable-windows-vm`. The hosted job does not need that second flag. The optional local guard tests require neither Windows nor browser tooling.
