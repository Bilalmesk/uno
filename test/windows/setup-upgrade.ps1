param(
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][ValidateSet('legacy', 'graceful')][string]$Mode,
    [string]$Predecessor,
    [switch]$DisposableRunner
)

$ErrorActionPreference = 'Stop'
$gracefulRevision = 'e8258b17e95c24bc056bc93218605bad1832371f'
$gracefulVersion = [version]'0.1.58'
$legacyVersion = [version]'0.1.49'

function Get-UnoProcesses {
    Get-Process -Name 'uno-shell','uno' -ErrorAction SilentlyContinue
}
function Get-UnoEntries {
    Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
        ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -eq 'Uno' }
}
function Invoke-Setup([string]$Setup, [string[]]$Options) {
    $p = Start-Process -FilePath $Setup -ArgumentList $Options -Wait -PassThru
    # 3010 is ERROR_SUCCESS_REBOOT_REQUIRED and 1641 is
    # ERROR_SUCCESS_REBOOT_INITIATED. Both are success codes an upgrade over a
    # running shell can return, and treating them as failure failed a
    # successful upgrade. Everything else still throws, including 1603.
    if ($p.ExitCode -notin 0, 3010, 1641) { throw "Setup exited with $($p.ExitCode); see installer logs" }
}
function Quote-Argument([string]$Value) { '"{0}"' -f $Value }
function Invoke-Bundle([string]$Setup, [string]$Log) {
    Invoke-Setup $Setup @('/quiet', '/norestart', '/log', (Quote-Argument $Log))
}
function Invoke-BundleExpectingRefusal([string]$Setup, [string]$Log) {
    # The opposite of Invoke-Bundle: this run has to fail. A success code here
    # means an older Setup installed over the newer one, which is the downgrade
    # the guard exists to stop.
    $p = Start-Process -FilePath $Setup -ArgumentList @('/quiet', '/norestart', '/log', (Quote-Argument $Log)) -Wait -PassThru
    return $p.ExitCode
}
function Assert-UpgradeShutdown($Previous, [object[]]$Remaining, [string]$Trace, [string]$Mode) {
    if (-not $Previous.HasExited) { throw "Quiet setup left the previous Uno shell running (PID $($Previous.Id))" }
    if ($Remaining.Count -ne 0) {
        $details = ($Remaining | ForEach-Object { "$($_.ProcessName) (PID $($_.Id))" }) -join ', '
        throw "Quiet setup left or launched an Uno process: $details"
    }
    $handled = [regex]::Match($Trace, '(?m)^shell: close: quitting, asked from outside\r?$')
    $waited = [regex]::Match($Trace, '(?m)^shell: close: quit asked from outside, app gone: true\r?$')
    if ($Mode -eq 'graceful') {
        if ($Previous.ExitCode -ne 0 -or -not $handled.Success -or -not $waited.Success -or $handled.Index -ge $waited.Index) {
            throw "The previous shell did not handle and complete the installer quit request (exit $($Previous.ExitCode))"
        }
    } elseif ($Previous.ExitCode -ne 1 -or $handled.Success -or $waited.Success) {
        # WiX CloseApplication sets TerminateProcess=1. A normal exit, or a
        # helper trace, would not exercise the fallback on this old version.
        throw "The legacy shell did not exercise WiX's force-close fallback (exit $($Previous.ExitCode))"
    }
}
function Wait-UnoBundleEntry([version]$CandidateVersion) {
    # Bundle registration can appear after Setup exits. Keep the bounded
    # retry, but require two consecutive reads of the same single entry at
    # the candidate version; an isolated final observation cannot pass.
    $polls = 0
    $previous = $null
    $entry = @()
    $waited = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        # The entry appears when Windows finishes registering it, which is not
        # the moment Setup exits. A flat thirty seconds turned that into a red
        # job on a loaded runner - the upgrade had worked, the shell and core
        # were running, the user data was intact, and the poll simply ran out -
        # and the change under test could not affect registration at all. The
        # budget is longer and the interval backs off, so a slow runner costs
        # time instead of a false failure. A genuine loss still ends here.
        $budget = 150
        while ($polls -lt 60 -and $waited.Elapsed.TotalSeconds -lt $budget) {
            $polls++
            $entry = @(Get-UnoEntries | Where-Object { $_.BundleCachePath -and -not $_.SystemComponent })
            $registration = $null
            [version]$observed = $null
            if ($entry.Count -eq 1 -and $entry[0].PSPath -and
                [version]::TryParse([string]$entry[0].DisplayVersion, [ref]$observed) -and
                $observed.Major -eq $CandidateVersion.Major -and
                $observed.Minor -eq $CandidateVersion.Minor -and
                $observed.Build -eq $CandidateVersion.Build) {
                $registration = $entry[0]
            }
            if ($registration -and $previous -and $registration.PSPath -eq $previous.PSPath -and
                $registration.BundleCachePath -eq $previous.BundleCachePath) {
                return
            }
            $previous = $registration
            Start-Sleep -Seconds ([Math]::Min(1 + [Math]::Floor($polls / 10), 5))
        }
        # Say what was actually seen, and say it in the log's own words when the
        # bundle reported losing its registration. Without this a lost
        # registration and a slow one both surface as "found 0", which is the
        # one fact that cannot be acted on.
        $seen = if ($entry.Count -eq 0) {
            'no Uno entry carrying a bundle cache path'
        } else {
            ($entry | ForEach-Object { "DisplayVersion=$($_.DisplayVersion); BundleCachePath=$($_.BundleCachePath); SystemComponent=$($_.SystemComponent)" }) -join ' | '
        }
        # What was there instead. "None qualified" says nothing about why, and
        # the difference between an entry with the wrong version, an entry
        # flagged SystemComponent, and no entry at all is the whole diagnosis.
        $everything = @(Get-UnoEntries)
        $allSeen = if ($everything.Count -eq 0) {
            'no Uno uninstall entry at all'
        } else {
            ($everything | ForEach-Object {
                "DisplayName=$($_.DisplayName); DisplayVersion=$($_.DisplayVersion); BundleCachePath=$($_.BundleCachePath); SystemComponent=$($_.SystemComponent)"
            }) -join ' | '
        }
        $reason = ''
        $upgradeLog = Join-Path $logs 'upgrade.log'
        if (Test-Path -LiteralPath $upgradeLog) {
            $decisive = @(Select-String -LiteralPath $upgradeLog -ErrorAction SilentlyContinue -Pattern @(
                'Failed to open registration key',
                'Failed to end session in per-user process',
                'Failed to configure per-user related bundle',
                'Failed to create embedded process'
            ))
            if ($decisive.Count -gt 0) {
                $reason = ' The upgrade log reports the bundle losing its own registration: ' +
                    (($decisive | ForEach-Object { $_.Line.Trim() }) -join ' | ')
            }
        }
        # Printed, not thrown. A throw goes through the runner's annotation
        # formatter, which truncates a long single line, and the part it cuts is
        # the part that says what was actually in the registry. These lines are
        # the whole diagnosis of a lost registration, so they get their own.
        # The audit is written here when the retry policy will need it, and only
        # once: a second write would double every line in the artifact.
        if (-not (Test-Path -LiteralPath (Join-Path $logs 'registry-audit.log'))) {
            try {
                Write-RegistryAudit $auditStarted (Join-Path $logs 'registry-audit.log')
                $script:auditWritten = $true
            } catch {
                Write-Warning "Could not write the registry audit for the signature check: $($_.Exception.Message)"
            }
        }
        $loss = Get-BurnRegistrationLoss $logs
        if ($loss.Matched) {
            Write-Host ('FAILED: this matches the known Burn defect - wixtoolset/issues#7675 (a per-user related bundle is detected once per registry bitness) and wixtoolset/issues#6589 / #9375 (Burn relaunches itself through RunOnce). Evidence: ' +
                ($loss.Evidence -join ' | '))
        } else {
            Write-Host ('FAILED: the lost registration does not carry the known Burn signature, so it is ours until proven otherwise: ' +
                ($loss.Evidence -join ' | '))
        }
        Write-Host "FAILED: no stable Uno bundle entry at $CandidateVersion after upgrade; last scan found $($entry.Count) - $seen"
        Write-Host "FAILED: every Uno entry seen: $allSeen"
        if ($reason) { Write-Host "FAILED:$reason" }
        throw "Expected a single stable Uno bundle entry at $CandidateVersion after upgrade; last scan found $($entry.Count) - $seen."
    } finally {
        $waited.Stop()
        Write-Host ("Uninstall entry after {0} poll(s), {1:N1}s" -f $polls, $waited.Elapsed.TotalSeconds)
    }
}
function Wait-PredecessorRegistered([version]$Version, [string]$Label) {
    # The upgrade only has something to upgrade over if the predecessor is
    # registered and its cached bundle is still on disk: Burn runs the previous
    # bundle's Package Cache copy for the related-bundle uninstall, and when that
    # file is gone the upgrade finishes with no Uno entry at all. That is what
    # the legacy arm kept reporting three steps later as "no Uno uninstall entry
    # at all", on two unrelated branches, and then passing on a re-run.
    #
    # So the state the upgrade depends on is asserted here, before the upgrade,
    # and a missing piece is a setup failure that names the piece.
    $deadline = (Get-Date).AddSeconds(120)
    $entry = @()
    $cachePath = $null
    while ((Get-Date) -lt $deadline) {
        $entry = @(Get-UnoEntries | Where-Object {
            $_.DisplayVersion -eq $Version.ToString() -and $_.BundleCachePath })
        if ($entry.Count -eq 1 -and (Test-Path -LiteralPath $entry[0].BundleCachePath)) {
            $cachePath = $entry[0].BundleCachePath
            break
        }
        Start-Sleep -Seconds 2
    }
    $everything = @(Get-UnoEntries)
    $allSeen = if ($everything.Count -eq 0) {
        'no Uno uninstall entry at all'
    } else {
        ($everything | ForEach-Object {
            "DisplayName=$($_.DisplayName); DisplayVersion=$($_.DisplayVersion); BundleCachePath=$($_.BundleCachePath)"
        }) -join ' | '
    }
    if ($entry.Count -ne 1) {
        Write-Host "SETUP FAILED: the $Label predecessor at $Version is not registered exactly once; saw $($entry.Count) matching entries - $allSeen"
        throw "Setup: the $Label predecessor at $Version was not registered before the upgrade (saw $($entry.Count) matching entries - $allSeen)."
    }
    if (-not $cachePath) {
        Write-Host "SETUP FAILED: the $Label predecessor at $Version is registered but its cached bundle is missing: $($entry[0].BundleCachePath) - $allSeen"
        throw "Setup: the $Label predecessor at $Version has no cached bundle on disk at $($entry[0].BundleCachePath), so the upgrade would have nothing to replace."
    }
    Write-Host "the $Label predecessor $Version is registered, with its cached bundle at $cachePath"
    return $entry
}

function Write-ArmSummary([string]$Line) {
    # The run list is the record of how often the known Burn defect bites, so the
    # outcome goes to the job summary as well as the log: a rescued green that
    # says so only in a log nobody opens hides the rate it exists to show.
    Write-Host $Line
    $summary = $env:GITHUB_STEP_SUMMARY
    if (-not $summary) { return }
    try {
        Add-Content -LiteralPath $summary -Value $Line
    } catch {
        Write-Warning "Could not add the outcome to the job summary: $($_.Exception.Message)"
    }
}
function Get-BurnRegistrationLoss([string]$Directory) {
    # Burn can lose the new bundle's own uninstall registration during an
    # upgrade, and the damage has a signature. Two open WiX issues describe the
    # parts: a per-user related bundle is detected once per registry bitness
    # (wixtoolset/issues#7675), and Burn writes a RunOnce value so a bundle can
    # resume after a reboot (wixtoolset/issues#6589, #9375). A retry is allowed
    # only when every part is present, so an unrelated upgrade failure still
    # fails the job.
    $evidence = @()
    $upgradeLog = Join-Path $Directory 'upgrade.log'
    $key = $null
    if (Test-Path -LiteralPath $upgradeLog) {
        $keyMatch = Select-String -LiteralPath $upgradeLog -Pattern 'Variable: WixBundleProviderKey = (\{[0-9A-Fa-f-]{36}\})' -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($keyMatch) { $key = $keyMatch.Matches[0].Groups[1].Value }
    }
    if (-not $key) {
        return @{ Matched = $false; Evidence = @('the upgrade log names no WixBundleProviderKey') }
    }

    # One: a RunOnce instance of the candidate ran from its own package cache.
    $runOnce = @()
    foreach ($where in @($env:TEMP, (Join-Path $Directory 'related'))) {
        if (-not $where -or -not (Test-Path -LiteralPath $where)) { continue }
        $runOnce += @(Get-ChildItem -LiteralPath $where -Filter 'Uno_*.runonce.log' -File -ErrorAction SilentlyContinue |
            Where-Object { (Get-Content -LiteralPath $_.FullName -Raw -ErrorAction SilentlyContinue) -match '/burn\.runonce' })
    }
    if ($runOnce.Count -gt 0) {
        $evidence += 'a RunOnce instance of the candidate ran from its package cache: ' +
            (($runOnce | ForEach-Object { $_.Name }) -join ', ')
    }

    # Two: a process asked for DELETE on the candidate's own uninstall key.
    $auditLog = Join-Path $Directory 'registry-audit.log'
    $deletes = @()
    if (Test-Path -LiteralPath $auditLog) {
        $deletes = @(Select-String -LiteralPath $auditLog -Pattern 'access=%%1537' -ErrorAction SilentlyContinue |
            Where-Object { $_.Line -match [regex]::Escape($key) } | ForEach-Object { $_.Line.Trim() })
    }
    if ($deletes.Count -gt 0) {
        $evidence += "a process deleted the candidate's own uninstall key $key : $($deletes[0])"
    }

    # Three: the candidate's entry was there and then was not.
    $watchLog = Join-Path $Directory 'registration-watch.log'
    $vanished = $null
    if (Test-Path -LiteralPath $watchLog) {
        $samples = @()
        foreach ($line in [IO.File]::ReadAllLines($watchLog)) {
            $m = [regex]::Match($line, '^(\S+) entries=\[(.*?)\] processes=\[(.*?)\]')
            if ($m.Success) {
                $samples += [pscustomobject]@{ Stamp = $m.Groups[1].Value; Line = $line; Has = $m.Groups[2].Value.Contains($key) }
            }
        }
        for ($i = 0; $i -lt $samples.Count; $i++) {
            if (-not $samples[$i].Has) { continue }
            for ($j = $i + 1; $j -lt $samples.Count; $j++) {
                if (-not $samples[$j].Has) {
                    $processesThen = ([regex]::Match($samples[$j].Line, 'processes=\[(.*?)\]')).Groups[1].Value
                    $vanished = "the entry was present at $($samples[$i].Stamp) and gone at $($samples[$j].Stamp); processes then: $processesThen"
                    break
                }
            }
            if ($vanished) { break }
        }
    }
    if ($vanished) { $evidence += $vanished }

    $matched = ($runOnce.Count -gt 0) -and ($deletes.Count -gt 0) -and [bool]$vanished
    if (-not $matched) {
        $evidence += 'the signature is incomplete: ' + (@(
                "RunOnce instance: $(if ($runOnce.Count -gt 0) { 'yes' } else { 'no' })",
                "delete of $key : $(if ($deletes.Count -gt 0) { 'yes' } else { 'no' })",
                "entry vanished: $(if ($vanished) { 'yes' } else { 'no' })") -join '; ')
    }
    return @{ Matched = $matched; Evidence = $evidence }
}
function Start-RegistryAudit {
    # The watcher can say when an Uno entry disappeared, but not who removed it,
    # and the candidates have all been wrong so far: the predecessor plans the
    # new bundle as a Downgrade with execute: None and removes nothing. Windows
    # will name the process itself if the key is audited. Object access auditing
    # is off on a fresh runner, and setting a SACL needs SeSecurityPrivilege, so
    # every step throws rather than quietly auditing nothing - a run with no
    # events must mean nothing was audited against, not that auditing was never
    # on.
    auditpol /set /subcategory:"Registry" /success:enable /failure:enable | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not enable registry auditing; the upgrade audit would see nothing' }
    $paths = @(
        @{ Hive = [Microsoft.Win32.RegistryHive]::CurrentUser; Key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'; View = [Microsoft.Win32.RegistryView]::Default },
        @{ Hive = [Microsoft.Win32.RegistryHive]::LocalMachine; Key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'; View = [Microsoft.Win32.RegistryView]::Default },
        @{ Hive = [Microsoft.Win32.RegistryHive]::LocalMachine; Key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'; View = [Microsoft.Win32.RegistryView]::Registry32 }
    )
    $keys = @()
    foreach ($path in $paths) {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($path.Hive, $path.View)
        $key = $base.OpenSubKey($path.Key, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [System.Security.AccessControl.RegistryRights]::ChangePermissions)
        if (-not $key) { throw "Could not open $($path.Key) for auditing" }
        $acl = $key.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Audit)
        $rule = New-Object System.Security.AccessControl.RegistryAuditRule(
            'Everyone',
            ([System.Security.AccessControl.RegistryRights]'Delete, SetValue'),
            [System.Security.AccessControl.InheritanceFlags]'ContainerInherit',
            [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AuditFlags]::Success)
        $acl.AddAuditRule($rule)
        $key.SetAccessControl($acl)
        $keys += $key
    }
    # The SACL persists on the key; the handles are closed here so a later run
    # is not blocked by them.
    foreach ($key in $keys) { $key.Dispose() }

    # Prove the pipeline end to end, before the upgrade, with an access this
    # script makes itself: write a value under an audited key, read the log back,
    # and require the event to be there. Without this a quiet audit cannot be
    # told apart from an audit that was never on - which is the failure this
    # whole function exists to avoid, one level up.
    $probeKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\UnoAuditProbe'
    $probeStarted = (Get-Date).AddSeconds(-1)
    New-Item -Path $probeKey -Force | Out-Null
    Set-ItemProperty -Path $probeKey -Name 'probe' -Value 'probe'
    Remove-Item -Path $probeKey -Recurse -Force
    # Three tries a second apart. A Security event can lag the access that
    # caused it on a loaded runner, and a proof that sometimes fails for its own
    # reasons stops being a gate: people learn to re-run it until it passes. One
    # lookback with no retry is exactly that.
    $probeEvents = @()
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            $probeEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4663; StartTime = $probeStarted } -ErrorAction Stop |
                Where-Object { $_.Message -match 'UnoAuditProbe' })
        } catch {
            $probeEvents = @()
        }
        if ($probeEvents.Count -gt 0) { break }
        if ($attempt -lt 3) { Start-Sleep -Seconds 1 }
    }
    if ($probeEvents.Count -eq 0) {
        throw 'Registry auditing did not see the fixture''s own access to an audited key; the upgrade audit would report an empty log for a log it could not read'
    }
}

function Write-RegistryAudit([datetime]$Since, [string]$LogPath) {
    # 4663 is "an attempt was made to access an object", and the event carries
    # the process image, the pid and the object name. Only the Uno uninstall
    # keys are printed, so the log stays a list of who touched what.
    # The distinction this function exists to keep: a Security log that could not
    # be read is not a log that was read and showed nothing. With
    # -ErrorAction SilentlyContinue both wrote the same line, so an empty audit
    # read as clean - the fourth instrument in this repository that would report
    # success on no evidence. A read that fails now says so in a line the
    # artifact carries, and the caller can tell the two apart.
    $events = @()
    $readError = $null
    # A filtered read that matches nothing throws NoMatchingEventsFound, and that
    # is a read: the query ran and found no matching event. PowerShell can also
    # raise it for some denied filtered reads, so the message alone is not a
    # verdict either way - the self-test in Start-RegistryAudit is what proves
    # the log can be read at all, and this only separates "ran, found nothing"
    # from "failed for another reason".
    try {
        $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4663; StartTime = $Since } -ErrorAction Stop |
            Where-Object { $_.Message -match 'Uninstall\\\{[0-9A-Fa-f-]{36}\}' })
    } catch {
        $noMatch = ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') -or
            ($_.Exception.Message -like '*No events were found that match*')
        if (-not $noMatch) { $readError = $_.Exception.Message }
    }
    if ($readError) {
        Add-Content -LiteralPath $LogPath -Value "could not read the Security log: $readError"
        return
    }
    if ($events.Count -eq 0) {
        Add-Content -LiteralPath $LogPath -Value 'no audited access to an Uno uninstall key'
        return
    }
    $written = 0
    foreach ($event in $events) {
        $xml = [xml]$event.ToXml()
        $data = @{}
        foreach ($node in $xml.Event.EventData.Data) { $data[$node.Name] = $node.'#text' }
        # The message match above is cheap and coarse; the object name is the
        # exact one. Without this the artifact is every registry access the
        # system made during the upgrade, which is a hundred thousand lines.
        if ($data['ObjectName'] -notlike '*\Uninstall\*') { continue }
        if ($written -ge 400) { Add-Content -LiteralPath $LogPath -Value '... more than 400 audited accesses, truncated'; break }
        $line = '{0} {1} pid={2} object={3} access={4}' -f $event.TimeCreated.ToString('HH:mm:ss.fff'),
            $data['ProcessName'], $data['ProcessId'], $data['ObjectName'], $data['AccessList']
        Add-Content -LiteralPath $LogPath -Value $line
        $written++
    }
}

function Start-RegistrationWatch([string]$Directory) {
    # A lost ARP entry leaves almost no trace: the bundle finishes, logs one
    # error line and exits 0. Sample the Uno entries and the process list while
    # the upgrade runs, so a recurrence says when the entry went and what was
    # running at that moment instead of only that it is missing afterwards.
    $watchLog = Join-Path $Directory 'registration-watch.log'
    $stopPath = Join-Path $Directory 'registration-watch.stop'
    Remove-Item -LiteralPath $stopPath -Force -ErrorAction SilentlyContinue
    $sampler = {
        param($LogPath, $StopPath)
        while (-not (Test-Path -LiteralPath $StopPath)) {
            $stamp = (Get-Date).ToString('HH:mm:ss.fff')
            # Every hive, not just the user's. Burn plans one related-bundle
            # action per registration it finds, and a plan with the same
            # uninstall in it twice is what the failing legacy log shows - the
            # first run deletes the cached setup, the second cannot find it, and
            # the bundle loses its own registration on the way out. A second
            # registration in another hive is the cheapest explanation for that
            # plan, and the user hive alone cannot show it.
            $entries = @(foreach ($hive in @(
                    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
                    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
                    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
                Get-ChildItem $hive -ErrorAction SilentlyContinue |
                    ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } |
                    Where-Object { $_.DisplayName -eq 'Uno' } |
                    ForEach-Object { "{0}|syscomp={1}|{2}|{3}" -f $_.DisplayVersion, $_.SystemComponent, ($hive -split ':')[0], $_.PSPath }
            })
            $processes = @(Get-Process -ErrorAction SilentlyContinue |
                Where-Object { $_.ProcessName -match '^(uno|uno-shell|msiexec|Uno-Setup.*)$' } |
                ForEach-Object { "{0}:{1}" -f $_.ProcessName, $_.Id })
            "{0} entries=[{1}] processes=[{2}]" -f $stamp, ($entries -join '; '), ($processes -join ', ') |
                Add-Content -LiteralPath $LogPath
            Start-Sleep -Milliseconds 250
        }
    }
    return Start-Job -ScriptBlock $sampler -ArgumentList $watchLog, $stopPath
}
function Stop-RegistrationWatch($Job, [string]$Directory) {
    if (-not $Job) { return }
    $stopPath = Join-Path $Directory 'registration-watch.stop'
    try { New-Item -ItemType File -Path $stopPath -Force | Out-Null } catch { }
    try { Stop-Job -Job $Job -ErrorAction SilentlyContinue } catch { }
    try { Remove-Job -Job $Job -Force -ErrorAction SilentlyContinue } catch { }
    Remove-Item -LiteralPath $stopPath -Force -ErrorAction SilentlyContinue
}

function Read-ShellTrace([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    # The running shell holds its log open, and a plain ReadAllText asks for a
    # share mode the writer may not have granted. This asks for read access
    # while allowing the writer to keep writing, and says what it could not do
    # rather than surfacing a bare .NET exception.
    try {
        $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        try {
            $reader = New-Object IO.StreamReader($stream)
            try { return $reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
    } catch {
        throw "Could not read the shell trace at $Path : $($_.Exception.Message)"
    }
}

# This script writes only fixtures on a separate disposable Windows runner in
# each matrix arm. Refuse existing Uno data or installations, not just apps.
if (-not $IsWindows -or -not $DisposableRunner) { throw 'Use a disposable Windows runner explicitly' }
$program = Join-Path $env:LOCALAPPDATA 'Uno'
$state = Join-Path $env:APPDATA 'uno'
if ((Get-UnoProcesses) -or (Get-UnoEntries) -or (Test-Path -LiteralPath $state) -or (Test-Path -LiteralPath $program)) {
    throw 'The disposable runner already contains an Uno process, installation or data directory'
}
$Candidate = (Resolve-Path -LiteralPath $Candidate).Path
$match = [regex]::Match((Split-Path -Leaf $Candidate), '^Uno-Setup-(\d+\.\d+\.\d+)\.exe$')
if (-not $match.Success) { throw 'Unexpected candidate Setup EXE name' }
$candidateVersion = [version]$match.Groups[1].Value
$logs = (New-Item -ItemType Directory -Force -Path 'upgrade-logs').FullName
$registrationWatch = $null
$oldEntries = @()
if ($Mode -eq 'legacy') {
    if ($Predecessor) { throw 'The legacy fixture must use the pinned public release' }
    $old = Join-Path $env:RUNNER_TEMP 'Uno-Setup-0.1.49.exe'
    $uri = 'https://github.com/Bilalmesk/uno/releases/download/v0.1.49/Uno-Setup-0.1.49.exe'
    $sha256 = '5C219F463CB77E20B8CC09BA153D1EB4A33DF05594BD41D58E0EE8E2E4B0B5F0'
    Invoke-WebRequest -Uri $uri -OutFile $old
    if ((Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash -ne $sha256) {
        throw 'Legacy Setup does not match the pinned release checksum'
    }
    Invoke-Bundle $old (Join-Path $logs 'previous.log')
    # The legacy arm used to discover this state instead of asserting it: the
    # upgrade ran whatever the previous bundle had left behind, and a lost
    # registration surfaced only after the upgrade as "no Uno uninstall entry at
    # all".
    Wait-PredecessorRegistered $legacyVersion 'legacy'
} else {
    if (-not $Predecessor) { throw 'A verified helper-capable predecessor Setup is required' }
    $old = (Resolve-Path -LiteralPath $Predecessor).Path
    $manifest = Get-Content -LiteralPath "$old.json" -Raw | ConvertFrom-Json
    if ($manifest.source -ne $gracefulRevision -or $manifest.version -ne $gracefulVersion.ToString() -or
        (Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash -ne $manifest.sha256) {
        throw 'The predecessor Setup does not match the pinned helper source and build manifest'
    }
    if ($candidateVersion -le $gracefulVersion) {
        throw 'The candidate must be newer than the test-only predecessor Setup'
    }
    # Bundle over bundle, which is the shape every user upgrades in: nobody has
    # a helper-capable MSI installed, they have the Setup exe.
    Invoke-Bundle $old (Join-Path $logs 'previous.log')
    $oldEntries = @(Wait-PredecessorRegistered $gracefulVersion 'helper-capable')
    foreach ($exe in @('uno.exe', 'uno-shell.exe')) {
        if ((Get-FileHash -LiteralPath (Join-Path $program $exe)).Hash -ne $manifest.payloads.$exe) {
            throw "Installed predecessor $exe did not match the fixture payload"
        }
    }
}

$before = (Get-FileHash -LiteralPath (Join-Path $program 'uno.exe')).Hash
$oldShell = Join-Path $program 'uno-shell.exe'
# The trace is read before the shell starts: a fresh runner has no log, and a
# running shell holds the file open, so the prefix is taken while it is ours.
$shellLogPath = Join-Path (Join-Path $env:APPDATA 'uno') 'uno.log'
$traceBefore = Read-ShellTrace $shellLogPath
$running = Start-Process -FilePath $oldShell -PassThru
$ownedCore = $null
$shellLog = Join-Path $state 'uno.log'
try {
    $oldCore = Join-Path $program 'uno.exe'
    for ($i = 0; $i -lt 45; $i++) {
        Start-Sleep -Seconds 1
        $running.Refresh()
        if ($running.HasExited) { throw 'The previous Uno shell exited before the test' }
        $cores = @(Get-Process -Name 'uno' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $oldCore })
        if ($cores.Count -eq 1) { $ownedCore = $cores[0] }
        if ($running.MainWindowHandle -ne [IntPtr]::Zero -and $ownedCore -and -not $ownedCore.HasExited) { break }
    }
    if ($running.MainWindowHandle -eq [IntPtr]::Zero -or -not $ownedCore -or $ownedCore.HasExited) {
        throw 'The previous version never showed a window with its installed core running'
    }

    $fixture = Join-Path $PSScriptRoot 'setup-upgrade-fixture.py'
    python $fixture seed $state
    if ($LASTEXITCODE -ne 0) { throw 'Could not seed synthetic upgrade data' }
    $running.Refresh()
    $ownedCore.Refresh()
    if ($running.HasExited -or $ownedCore.HasExited) { throw 'The previous app stopped before Setup was started' }
    Write-Host "The previous $Mode shell (PID $($running.Id)) and core (PID $($ownedCore.Id)) are running"

    # The session has to survive the upgrade. Moving removal between owners once
    # made every upgrade clear it - the predecessor's uninstall is a real
    # uninstall, so the cleanup the MSI guards against during an upgrade ran -
    # and the fixture noticed only a staging file. Reading the session itself is
    # the assertion that would have caught it on the day it was introduced.
    # Every file that is the login itself: the two at the profile root and
    # everything under account-sessions, where an account's own session lives.
    # Listed by walking the directory rather than by naming files, so a new file
    # in there is covered without anyone remembering to add it. Settings are not
    # included: the app may legitimately rewrite config.json on the way out, and
    # a setting is not a session.
    $sessionFiles = @('session.bin', 'session.json')
    $accountSessions = Join-Path $state 'account-sessions'
    if (Test-Path -LiteralPath $accountSessions) {
        $sessionFiles += @(Get-ChildItem -LiteralPath $accountSessions -File -Recurse |
            ForEach-Object { $_.FullName.Substring($state.Length).TrimStart([char]'\', [char]'/') })
    }
    $sessionBefore = @{}
    foreach ($name in $sessionFiles) {
        $path = Join-Path $state $name
        $sessionBefore[$name] = if (Test-Path -LiteralPath $path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash } else { '' }
    }
    # A file that was never there cannot be shown to survive: with both hashes
    # empty this whole assertion would pass while proving nothing.
    if (-not $sessionBefore['session.bin'] -or -not $sessionBefore['session.json']) {
        throw 'The fixture seeded no session for the upgrade to preserve; the session assertion would pass without proving anything'
    }

    $registrationWatch = Start-RegistrationWatch $logs
    $auditStarted = Get-Date
    $auditWritten = $false
    Start-RegistryAudit
    # The log path is named once and used by both the upgrade and the audit's
    # window, so the registry events read afterwards cover exactly the run that
    # produced that log.
    $upgradeLog = Join-Path $logs 'upgrade.log'
    # The audit is written even when an assertion between the upgrade and here
    # throws. Those assertions are about the upgrade having worked; the audit is
    # about who removed the registration, and losing it on the run that needs it
    # most is the wrong trade.
    Invoke-Bundle $Candidate $upgradeLog
    # Assert immediately, before the test can terminate a fixture process.
    $running.Refresh()
    $ownedCore.Refresh()
    $remaining = @(Get-UnoProcesses)
    if (-not $ownedCore.HasExited) { throw "Quiet setup left the previous Uno core running (PID $($ownedCore.Id))" }
    $traceAfter = Read-ShellTrace $shellLog
    if (-not $traceAfter.StartsWith($traceBefore, [StringComparison]::Ordinal)) {
        throw 'Setup rewrote the previous shell trace instead of appending to it'
    }
    $newTrace = $traceAfter.Substring($traceBefore.Length)
    Assert-UpgradeShutdown $running $remaining $newTrace $Mode

    python $fixture verify $state
    if ($LASTEXITCODE -ne 0) { throw 'Upgrade changed synthetic session, database, settings or downloads' }
    $sessionAfter = @{}
    foreach ($name in $sessionFiles) {
        $path = Join-Path $state $name
        $sessionAfter[$name] = if (Test-Path -LiteralPath $path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash } else { '' }
        if ($sessionAfter[$name] -ne $sessionBefore[$name]) {
            throw "The upgrade changed or removed $name in the profile; a person would be signed out by an upgrade"
        }
    }
    # Printed, not only asserted, and printed from the two readings rather than
    # from one: a line that filled both sides of the arrow from the same variable
    # would read as evidence while proving nothing, because it could not differ
    # from its own premise. These are the before and the after, read separately.
    Write-Host ("Session survived the upgrade: {0} file(s); session.bin {1}.. -> {2}.., session.json {3}.. -> {4}.." -f
        $sessionFiles.Count, $sessionBefore['session.bin'].Substring(0, 8), $sessionAfter['session.bin'].Substring(0, 8),
        $sessionBefore['session.json'].Substring(0, 8), $sessionAfter['session.json'].Substring(0, 8))
    foreach ($exe in @('uno.exe', 'uno-shell.exe')) {
        $expected = (Get-FileHash -LiteralPath (Join-Path (Split-Path -Parent $Candidate) $exe)).Hash
        $actual = (Get-FileHash -LiteralPath (Join-Path $program $exe)).Hash
        if ($expected -ne $actual) { throw "Upgrade did not install the new $exe" }
    }
    if ((Get-FileHash -LiteralPath (Join-Path $program 'uno.exe')).Hash -eq $before) {
        throw 'Previous and upgraded core unexpectedly have the same hash'
    }
    foreach ($entry in $oldEntries) {
        if (Test-Path -LiteralPath $entry.PSPath) { throw 'The old helper-capable MSI is still registered after upgrade' }
    }
    # A retry is allowed only for the known Burn defect, only once, and the
    # outcome is always printed: a green that does not say it was rescued is a
    # green that lies about what the upgrade did.
    $rescued = $false
    $armCompleted = $false
    try {
        Wait-UnoBundleEntry $candidateVersion
    } catch {
        $loss = Get-BurnRegistrationLoss $logs
        if (-not $loss.Matched) {
            Write-Host 'The first attempt lost the bundle registration without the known Burn signature, so it is not retried'
            throw
        }
        Write-Host 'The first attempt lost the bundle registration with the known Burn signature:'
        foreach ($line in $loss.Evidence) { Write-Host "  $line" }
        Write-Host 'Known defect: wixtoolset/issues#7675 (a per-user related bundle is detected once per registry bitness) and wixtoolset/issues#6589 / #9375 (Burn relaunches itself through RunOnce). Retrying the upgrade arm once.'
        $retryLog = Join-Path $logs 'upgrade-retry.log'
        try {
            Invoke-Bundle $Candidate $retryLog
            Wait-UnoBundleEntry $candidateVersion
        } catch {
            Write-Host 'The retry did not restore the registration either'
            throw
        }
        $rescued = $true
    }
    # And it has to still be there when the session is over. The failing run's
    # entry existed from the first sample of the watch and was gone thirty-three
    # seconds later, while Setup still exited 0 - so a check that passes at first
    # sighting is exactly the check that missed it. This one is read after
    # everything else has run, and it is the assertion the fixture was missing.
    $finalEntries = @(Get-UnoEntries | Where-Object { $_.BundleCachePath -and -not $_.SystemComponent })
    $finalMatch = @($finalEntries | Where-Object { [string]$_.DisplayVersion -eq [string]$candidateVersion })
    if ($finalMatch.Count -ne 1) {
        $everything = @(Get-UnoEntries)
        $allSeen = if ($everything.Count -eq 0) {
            'no Uno uninstall entry at all'
        } else {
            ($everything | ForEach-Object { "DisplayVersion=$($_.DisplayVersion); BundleCachePath=$($_.BundleCachePath); SystemComponent=$($_.SystemComponent)" }) -join ' | '
        }
        throw "After the upgrade finished, the $candidateVersion bundle entry was not there exactly once (found $($finalMatch.Count) of $($finalEntries.Count) candidate entries). Every Uno entry seen: $allSeen"
    }
    # The audit is collected here, after the last assertion about the upgrade and
    # before the refusal run, so it covers the upgrade and nothing that came
    # later. A capture failure is secondary: it warns rather than replacing a
    # failure of the upgrade itself.
    try {
        # Already written when a failed wait needed the signature; a second pass
        # would append every line to the artifact twice.
        if (-not $auditWritten) {
            Write-RegistryAudit $auditStarted (Join-Path $logs 'registry-audit.log')
            $auditWritten = $true
        }
    } catch {
        Write-Warning "Could not write the registry audit: $($_.Exception.Message)"
    }

    # The refusal, proved rather than assumed. The older Setup is run over the
    # current install and has to fail; a success is a downgrade, and it is the
    # exact trade this change would otherwise make - a double removal swapped
    # for a silent one. The current registration has to survive the attempt.
    # Every arm has an older Setup to run over the current install: the
    # published release or the pinned legacy one is the older bundle, and the
    # graceful arm's is the built predecessor.
    $older = if ($Predecessor) { $Predecessor } else { $old }
    if ($older) {
        $refusalLog = Join-Path $logs 'downgrade.log'
        $refusalExit = Invoke-BundleExpectingRefusal $older $refusalLog
        if ($refusalExit -in 0, 3010, 1641) {
            throw "The older Setup installed over the current version instead of refusing (exit $refusalExit); see $refusalLog"
        }
        $survived = @(Get-UnoEntries | Where-Object { $_.BundleCachePath -and -not $_.SystemComponent } |
            Where-Object { [string]$_.DisplayVersion -eq [string]$candidateVersion })
        if ($survived.Count -ne 1) {
            $all = @(Get-UnoEntries)
            $allSeen = if ($all.Count -eq 0) { 'no Uno uninstall entry at all' } else {
                ($all | ForEach-Object { "DisplayVersion=$($_.DisplayVersion); BundleCachePath=$($_.BundleCachePath)" }) -join ' | '
            }
            throw "A refused downgrade still disturbed the current registration (found $($survived.Count) $candidateVersion entries). Every Uno entry seen: $allSeen"
        }
        Write-Host "The older Setup refused to install over $candidateVersion (exit $refusalExit) and the current registration survived"
    }
    $outcome = if ($rescued) {
        'RESCUED ON RETRY - the first attempt lost the bundle registration with the known Burn defect (wixtoolset/issues#7675, #6589, #9375) and the retry registered it'
    } else {
        'passed first time'
    }
    $armCompleted = $true
    Write-Host "Upgrade arm outcome: $outcome"
    Write-Host "$Mode upgrade proved shell shutdown, a surviving registration, a refused downgrade and preserved synthetic session, databases, settings and download bytes"
} finally {
    # Exactly one summary line per arm, written here so it is there whether the
    # arm passed, was rescued or threw.
    if ($armCompleted) {
        if ($rescued) {
            Write-ArmSummary 'upgrade arm: RESCUED ON RETRY (Burn runonce registration loss; wixtoolset#7675, #6589)'
        } else {
            Write-ArmSummary 'upgrade arm: passed first time'
        }
    } else {
        Write-ArmSummary 'upgrade arm: FAILED'
    }
    # Nothing above may cost the registry audit. If the run threw before it was
    # written, collect it here - once, and without letting a capture failure
    # replace the error that is already on its way out.
    if (-not $auditWritten -and $auditStarted) {
        try {
            Write-RegistryAudit $auditStarted (Join-Path $logs 'registry-audit.log')
        } catch {
            Write-Warning "Could not write the registry audit: $($_.Exception.Message)"
        }
    }
    # Keep diagnostics and clean up by retained process handle only. Nothing
    # that could make a failing shutdown assertion pass runs before that check.
    foreach ($process in @($running, $ownedCore)) {
        if (-not $process) { continue }
        try {
            $process.Refresh()
            if (-not $process.HasExited) { $process.Kill() }
        } catch {
            Write-Warning "Could not clean up the fixture's process (PID $($process.Id)): $_"
        }
    }
    if (Test-Path -LiteralPath $shellLog) {
        Copy-Item -LiteralPath $shellLog -Destination (Join-Path $logs 'uno-shell.log') -ErrorAction Continue
    }
    # Burn writes the related bundle's own uninstall log to TEMP rather than to
    # the path passed here, so when the old bundle removes the new bundle's
    # registration the only evidence lived in a file nothing collected. Keep
    # those logs with the rest of the proof.
    Stop-RegistrationWatch $registrationWatch $logs
    $tempLogs = @(Get-ChildItem -Path $env:TEMP -Filter 'Uno_*.log' -File -ErrorAction SilentlyContinue)
    if ($tempLogs.Count -gt 0) {
        $related = Join-Path $logs 'related'
        New-Item -ItemType Directory -Force -Path $related | Out-Null
        foreach ($tempLog in $tempLogs) {
            Copy-Item -LiteralPath $tempLog.FullName -Destination $related -ErrorAction Continue
        }
    }
}
