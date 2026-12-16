param([Parameter(Mandatory)][string]$Candidate)

$ErrorActionPreference = 'Stop'
# This integration fixture must not upgrade or clean up an existing runner
# session. In particular, don't mistake one for a process launched by Setup.
if (Get-Process -Name 'uno-shell','uno' -ErrorAction SilentlyContinue) {
    throw 'An Uno process was already running before the upgrade fixture started'
}
$logs = (New-Item -ItemType Directory -Force 'upgrade-logs').FullName
$old = Join-Path $env:RUNNER_TEMP 'Uno-Setup-0.1.49.exe'
$uri = 'https://github.com/Bilalmesk/uno/releases/download/v0.1.49/Uno-Setup-0.1.49.exe'
$sha256 = '5C219F463CB77E20B8CC09BA153D1EB4A33DF05594BD41D58E0EE8E2E4B0B5F0'
Invoke-WebRequest -Uri $uri -OutFile $old
if ((Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash -ne $sha256) {
    throw 'Previous Setup does not match the pinned release checksum'
}

function Install-Quietly([string]$Setup, [string]$Log) {
    $p = Start-Process -FilePath (Resolve-Path $Setup) -ArgumentList '/quiet','/norestart','/log',("`"$Log`"") -Wait -PassThru
    # 3010 is ERROR_SUCCESS_REBOOT_REQUIRED and 1641 is
    # ERROR_SUCCESS_REBOOT_INITIATED. Both are success codes an upgrade over a
    # running shell can return; treating them as failure failed a successful
    # upgrade. A genuinely failed install still throws: 1603, 1618 and any
    # other code are not in this list.
    if ($p.ExitCode -notin 0, 3010, 1641) { throw "Setup exited with $($p.ExitCode); see installer logs" }
}

Install-Quietly $old (Join-Path $logs 'previous.log')

$program = Join-Path $env:LOCALAPPDATA 'Uno'
$state = (New-Item -ItemType Directory -Force (Join-Path $env:APPDATA 'uno')).FullName
$files = @{
    'session.bin' = 'synthetic encrypted-session marker'
    'session.json' = '{}'
    'config.json' = '{"theme":"graphite"}'
}
foreach ($name in $files.Keys) { Set-Content -LiteralPath (Join-Path $state $name) -Value $files[$name] -NoNewline }
$downloads = (New-Item -ItemType Directory -Force (Join-Path $state 'downloads')).FullName
Set-Content -LiteralPath (Join-Path $downloads 'keep.txt') -Value 'synthetic download' -NoNewline
$acct = 'ab1234567890abcdef1234567890abcd'
$sessions = (New-Item -ItemType Directory -Force (Join-Path $state 'account-sessions')).FullName
$account = (New-Item -ItemType Directory -Force (Join-Path $state "accounts/$acct")).FullName
$profileFiles = @(
    (Join-Path $sessions "$acct.bin"),
    (Join-Path $sessions "$acct.bin.tmp"),
    (Join-Path $sessions "$acct.json"),
    (Join-Path $sessions "$acct.json.tmp"),
    (Join-Path $state 'session.bin.tmp'),
    (Join-Path $account 'uno.db'),
    (Join-Path $account 'config.json')
)
foreach ($file in $profileFiles) { Set-Content -LiteralPath $file -Value 'synthetic' -NoNewline }
$before = (Get-FileHash -LiteralPath (Join-Path $program 'uno.exe')).Hash

# An upgrade has to cope with a running app that cannot be asked to leave.
# 0.1.49 predates the quit request, so this is the fallback path: the installer
# terminates it. What has to hold is that the setup still finishes and nothing
# of ours is left running afterwards.
$oldShell = Join-Path $program 'uno-shell.exe'
$running = Start-Process -FilePath $oldShell -PassThru
try {
    for ($i = 0; $i -lt 45; $i++) {
        Start-Sleep -Seconds 1
        $running.Refresh()
        if ($running.MainWindowHandle -ne [IntPtr]::Zero) { break }
    }
    if ($running.MainWindowHandle -eq [IntPtr]::Zero) { throw 'The previous version never showed a window' }
    Write-Host 'the previous version is running while the upgrade starts'

    Install-Quietly $Candidate (Join-Path $logs 'upgrade.log')
    # Assert before test cleanup can hide a failed shutdown or an unexpected launch.
    $running.Refresh()
    if (-not $running.HasExited) {
        throw "Quiet setup left the previous Uno shell running (PID $($running.Id))"
    }
    $unexpected = @(Get-Process -Name 'uno-shell','uno' -ErrorAction SilentlyContinue)
    if ($unexpected.Count -ne 0) {
        $details = ($unexpected | ForEach-Object { "$($_.ProcessName) (PID $($_.Id))" }) -join ', '
        throw "Quiet setup left or launched an Uno process: $details"
    }
} finally {
    # Only clean up the exact old shell this fixture launched.
    try {
        $running.Refresh()
        if (-not $running.HasExited) { $running.Kill() }
    } catch {
        Write-Warning "Could not clean up the upgrade fixture's old shell (PID $($running.Id)): $_"
    }
}
foreach ($name in $files.Keys) {
    if ((Get-Content -LiteralPath (Join-Path $state $name) -Raw) -ne $files[$name]) {
        throw "Upgrade changed or removed $name"
    }
}
if ((Get-Content -LiteralPath (Join-Path $downloads 'keep.txt') -Raw) -ne 'synthetic download') {
    throw 'Upgrade changed or removed a downloaded file'
}

foreach ($file in $profileFiles) {
    if ((Get-Content -LiteralPath $file -Raw) -ne 'synthetic') {
        throw 'Upgrade changed or removed a synthetic account file'
    }
}
foreach ($exe in @('uno.exe','uno-shell.exe')) {
    $expected = (Get-FileHash -LiteralPath (Join-Path (Split-Path -Parent $Candidate) $exe)).Hash
    $actual = (Get-FileHash -LiteralPath (Join-Path $program $exe)).Hash
    if ($expected -ne $actual) { throw "Upgrade did not install the new $exe" }
}
if ((Get-FileHash -LiteralPath (Join-Path $program 'uno.exe')).Hash -eq $before) {
    throw 'Previous and upgraded core unexpectedly have the same hash'
}
# The bundle writes its own entry in the Uninstall list, and that write can land
# a moment after the setup process exits. Reading once raced it three times in
# half an hour. This waits for the entry, and still fails hard when it never
# arrives: an empty list is a broken upgrade, not a slow one.
$entry = @()
$polls = 0
$agreed = 0
$waited = [System.Diagnostics.Stopwatch]::StartNew()
while ($waited.Elapsed.TotalSeconds -lt 30) {
    $polls++
    $entry = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
        ForEach-Object { Get-ItemProperty $_.PSPath } |
        Where-Object { $_.DisplayName -eq 'Uno' -and $_.BundleCachePath -and -not $_.SystemComponent })
    # One poll seeing exactly one entry is not enough: a second entry can land a
    # second later, and the old single read, arriving later, would have seen it.
    if ($entry.Count -eq 1) {
        $agreed++
        if ($agreed -ge 2) { break }
    } else {
        $agreed = 0
    }
    Start-Sleep -Seconds 1
}
$waited.Stop()
Write-Host ("Uninstall entry after {0} poll(s), {1:N1}s" -f $polls, $waited.Elapsed.TotalSeconds)
if ($entry.Count -ne 1) { throw "Expected one Uno entry after upgrade, found $($entry.Count)" }
Write-Host 'Upgrade preserved the synthetic session, settings and download and installed both candidate binaries.'
