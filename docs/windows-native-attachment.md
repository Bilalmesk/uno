# Windows native attachment fixture

`test/windows/attachment-pipe.ps1` is a manual regression check for the native file picker and staged uploads. The draft-only workflow from PR #199 was removed before merge. A green normal build or browser harness does **not** mean this probe ran. The [historical proof run](https://github.com/Bilalmesk/uno/actions/runs/50480168686) is evidence for its recorded tree only.

## Run on an isolated Windows desktop

Use an unlocked, disposable English Windows session with WebView2, Windows PowerShell, and the Go and Rust toolchains required by the checkout. The probe puts the shell and picker in the foreground and moves the pointer. Do not run it on a desktop someone is using. Start at the repository root in a clean checkout of the exact candidate. No Telegram sign-in, production core, installer, or real files are required.

```powershell
$ErrorActionPreference = 'Stop'
git log -1 --format="commit=%H tree=%T"
if ($LASTEXITCODE -ne 0) { throw 'Could not identify the checkout' }

cargo build --locked --release --manifest-path shell/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw 'Shell build failed' }

go test -p 2 ./internal/server -run '^TestKilledUploadStageOwnerLeavesNoFile$' -count=1 -v
if ($LASTEXITCODE -ne 0) { throw 'Stage cleanup test failed' }

$dir = Join-Path ([IO.Path]::GetTempPath()) ("uno-attachment-proof-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$built = 'shell/target/release/uno-shell.exe'
$shell = Join-Path $dir 'uno-shell.exe'
Copy-Item -LiteralPath $built -Destination $shell
$sha = (Get-FileHash -LiteralPath $built -Algorithm SHA256).Hash
if ((Get-FileHash -LiteralPath $shell -Algorithm SHA256).Hash -cne $sha) {
    throw 'Fixture shell does not match the candidate build'
}

go build -p 2 -o (Join-Path $dir 'uno.exe') ./test/pipe/attachment
if ($LASTEXITCODE -ne 0) { throw 'Synthetic core build failed' }

powershell.exe -NoProfile -STA -File test/windows/attachment-pipe.ps1 -Shell $shell -FixtureDir $dir
if ($LASTEXITCODE -ne 0) { throw 'Native attachment fixture failed' }
if ((Get-FileHash -LiteralPath $shell -Algorithm SHA256).Hash -cne $sha) {
    throw 'The exercised shell changed during the fixture'
}
Write-Host "Exercised shell SHA-256: $sha; fixture directory: $dir"
```

Save the checkout commit and tree, shell digest, cleanup-test result, and native fixture output before disposing of the Windows session. Confirm the Go test ran by looking for its named `PASS`, not just a zero exit status. The native fixture covers the small-file path, a 64 MiB + 1 byte staged file in 33 bounded frames with one final request, and cancellation, account switching, and quitting. The separate Go test covers removal of the temporary file when the staging owner is killed. The synthetic core does not establish a successful upload to Telegram.

If the picker cannot take focus or the desktop is locked, record the run as blocked and rerun in a clean interactive session. Do not report that as a pass. This runbook preserves the manual check; it does not decide when CI should run it or whether it gates merges.
