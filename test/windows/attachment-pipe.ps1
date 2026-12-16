param(
    [Parameter(Mandatory)][string] $Shell,
    [Parameter(Mandatory)][string] $FixtureDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AttachmentProbeWin32 {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint mode);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    public static uint ProcessOf(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extra);
}
'@
$AE = [System.Windows.Automation.AutomationElement]
$Button = [System.Windows.Automation.ControlType]::Button
$Edit = [System.Windows.Automation.ControlType]::Edit
$Descendants = [System.Windows.Automation.TreeScope]::Descendants
$FixtureDir = (Resolve-Path $FixtureDir).Path
$Shell = (Resolve-Path $Shell).Path
$env:UNO_STUB_DIR = $FixtureDir
$env:APPDATA = Join-Path $FixtureDir 'app-data'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $FixtureDir 'edge-fixture'
$fixtureCore = Join-Path $FixtureDir 'uno.exe'
# The only files the picker can receive are synthetic files created here.
[IO.File]::WriteAllBytes((Join-Path $FixtureDir 'fixture-small.bin'), [Text.Encoding]::ASCII.GetBytes('SMALL'))
foreach ($label in 'large', 'cancel', 'quit') {
    $file = [IO.File]::Create((Join-Path $FixtureDir "fixture-$label.bin"))
    try {
        $file.SetLength(67108865L)
        $file.WriteByte(61)
        $file.Position = 67108864L
        $file.WriteByte(79)
    } finally { $file.Dispose() }
}
$expectedHash = (Get-FileHash (Join-Path $FixtureDir 'fixture-large.bin') -Algorithm SHA256).Hash.ToLowerInvariant()

function Dump-ControlTree([switch] $Raw) {
    # A timeout here has two possible owners: the app never drew the thing, or
    # the selector does not match what it drew. Guessing between them wasted a
    # run, so on a timeout the tree is printed and the next run says which.
    $view = if ($Raw) { 'Raw' } else { 'Control' }
    try {
        $root = $AE::FromHandle($Window)
        if ($null -eq $root) { Write-Host 'UIA: no automation root for the shell window'; return }
        $walker = if ($Raw) { [System.Windows.Automation.TreeWalker]::RawViewWalker }
            else { [System.Windows.Automation.TreeWalker]::ControlViewWalker }
        $queue = [System.Collections.Generic.Queue[object]]::new()
        $queue.Enqueue(@($root, 0))
        $seen = 0
        while ($queue.Count -gt 0 -and $seen -lt 120) {
            $item = $queue.Dequeue()
            $node = $item[0]
            $depth = [int]$item[1]
            try {
                $current = $node.Current
                $name = ($current.Name -replace "`r|`n", ' ')
                Write-Host ("UIA {0}{1} name='{2}' id='{3}' offscreen={4} enabled={5} hwnd={6} pid={7}" -f ('  ' * $depth), $current.ControlType.ProgrammaticName, $name, $current.AutomationId, $current.IsOffscreen, $current.IsEnabled, $current.NativeWindowHandle, $current.ProcessId)
                $seen++
                $child = $walker.GetFirstChild($node)
                while ($null -ne $child) {
                    $queue.Enqueue(@($child, $depth + 1))
                    $child = $walker.GetNextSibling($child)
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {}
        }
        Write-Host "UIA ${view}: $seen controls printed"
    } catch {
        Write-Host "UIA ${view}: dumping the tree failed: $($_.Exception.Message)"
    }
}
function Wait-Proof([string] $What, [scriptblock] $Probe, [int] $Seconds = 35) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
        $failed = Join-Path $FixtureDir 'failed.json'
        if (Test-Path $failed) { throw "Fixture rejected request: $(Get-Content $failed -Raw)" }
        $value = & $Probe
        if ($null -ne $value -and $value -ne $false) { return $value }
        Start-Sleep -Milliseconds 150
    }
    Dump-ControlTree
    Dump-ControlTree -Raw
    throw "Timed out waiting for $What"
}
function Read-Marker([string] $Name) {
    $path = Join-Path $FixtureDir "$Name.json"
    return Wait-Proof $Name {
        if (Test-Path $path) {
            # The fixture may still be writing its single marker.
            try { Get-Content $path -Raw | ConvertFrom-Json } catch {}
        }
    }
}
function Wait-RenderedChat([string] $Tag, [string] $Scope) {
    foreach ($phase in 'bootstrap', 'state', 'dialogs', 'chat-rendered') {
        $proof = Read-Marker "$phase-$Tag"
        if ($proof.scope -ne $Scope -or ($phase -eq 'chat-rendered' -and $proof.peer -ne 'user:7')) {
            throw "The renderer did not boot the expected synthetic account/chat at $phase"
        }
        Write-Host "Attachment fixture: renderer reached $phase for profile $Tag"
    }
}
function Find-Control($Root, $Type, [string] $Name, [string] $Id = '') {
    $condition = [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, $Type)
    foreach ($node in $Root.FindAll($Descendants, $condition)) {
        try {
            $current = $node.Current
            if ($current.IsOffscreen -or -not $current.IsEnabled) { continue }
            if (($Id -and $current.AutomationId -eq $Id) -or ($Name -and $current.Name -match $Name)) { return $node }
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
    }
}
function Shell-Control($Type, [string] $Name, [string] $Id = '') {
    return Wait-Proof "Uno control $Name" {
        try { Find-Control ($AE::FromHandle($Window)) $Type $Name $Id }
        catch [System.Windows.Automation.ElementNotAvailableException] {}
    }
}
function Invoke-Control($Control, [IntPtr] $Owner) {
    $invoke = $null
    if ($Control.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref] $invoke)) {
        # Opening the file picker can block a synchronous automation invoke.
        # Use the actual scoped pointer action below for that button.
        if ($Control.Current.Name -ne 'Attach a file') {
            $invoke.Invoke()
            return
        }
    }
    [void][AttachmentProbeWin32]::SetForegroundWindow($Owner)
    if ([AttachmentProbeWin32]::GetForegroundWindow() -ne $Owner) { throw 'Refused to click outside the expected test window' }
    $point = [System.Windows.Point]::new(0.0, 0.0)
    if (-not $Control.TryGetClickablePoint([ref] $point)) { throw 'UI Automation could not locate a clickable point' }
    [void][AttachmentProbeWin32]::SetCursorPos([int]$point.X, [int]$point.Y)
    [AttachmentProbeWin32]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
    [AttachmentProbeWin32]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
}
function Open-FixtureChat {
    Invoke-Control (Shell-Control $Button '(?:^|\s)Attachment Fixture Chat(?:$|\s)') $Window
}
function Select-Fixture([string] $Label) {
    $attach = Shell-Control $Button '^Attach a file$' 'btn-attach'
    Invoke-Control $attach $Window
    $picker = Wait-Proof 'the Uno-owned Windows file picker' {
        $handle = [AttachmentProbeWin32]::GetForegroundWindow()
        if ($handle -eq [IntPtr]::Zero -or $handle -eq $Window) { return }
        # GA_ROOTOWNER: don't type into Explorer or into an unrelated modal.
        if ([AttachmentProbeWin32]::GetAncestor($handle, 3) -ne $Window) { return }
        $root = $AE::FromHandle($handle)
        $entry = Find-Control $root $Edit '^File name:?$' '1148'
        if ($null -ne $entry) { [pscustomobject]@{ Hwnd=$handle; Root=$root; Entry=$entry } }
    }
    $value = $null
    if (-not $picker.Entry.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref] $value)) {
        throw 'The Windows picker filename field does not expose ValuePattern'
    }
    $value.SetValue((Join-Path $FixtureDir "fixture-$Label.bin"))
    $open = Wait-Proof 'Open in the owned picker' { Find-Control $picker.Root $Button '^Open$' '1' }
    Invoke-Control $open $picker.Hwnd
    return Shell-Control $Button '^Send file$' 'attachment-send'
}
function Require-NoEarlyTransfer {
    foreach ($marker in 'small','completed','cancel-chunk','quit-chunk') {
        if (Test-Path (Join-Path $FixtureDir "$marker.json")) { throw "Found premature or repeated $marker" }
    }
}
if (Get-Process -Name 'uno-shell' -ErrorAction SilentlyContinue) { throw 'Refusing to run the synthetic probe while another Uno shell is running' }
$proc = Start-Process -FilePath $Shell -PassThru
$core = $null
try {
    $Window = Wait-Proof 'native Uno window' {
        $proc.Refresh()
        if ($proc.HasExited) { throw "Native shell exited early: $($proc.ExitCode)" }
        $candidate = $proc.MainWindowHandle
        if ($candidate -ne [IntPtr]::Zero -and [AttachmentProbeWin32]::ProcessOf($candidate) -eq $proc.Id -and
            [AttachmentProbeWin32]::IsWindowVisible($candidate) -and [AttachmentProbeWin32]::GetAncestor($candidate, 2) -eq $candidate) {
            $candidate
        }
    }
    $core = Get-Process -Id (Read-Marker 'started').pid
    if ($core.Path -ne $fixtureCore) { $core = $null; throw 'The synthetic core did not start from its own directory' }
    Wait-RenderedChat '11' '11001100110011001100110011001100'
    Open-FixtureChat
    $small = Select-Fixture 'small'
    Require-NoEarlyTransfer
    Invoke-Control $small $Window
    if ((Read-Marker 'small').scope -ne '11001100110011001100110011001100') { throw 'Wrong scope for the small legacy request' }

    Invoke-Control (Select-Fixture 'large') $Window
    $result = Read-Marker 'completed'
    if ($result.size -ne 67108865 -or $result.chunks -ne 33 -or $result.sha256 -ne $expectedHash -or
        $result.scope -ne '11001100110011001100110011001100') { throw "Wrong native staging receipt: $($result | ConvertTo-Json -Compress)" }

    Invoke-Control (Select-Fixture 'cancel') $Window
    if ((Read-Marker 'cancel-chunk').received -ne 2097152) { throw 'No first chunk before cancellation' }
    Invoke-Control (Shell-Control $Button '^Cancel$' 'attachment-cancel') $Window
    if ((Read-Marker 'canceled').scope -ne '11001100110011001100110011001100') { throw 'Cancel crossed account scope' }

    Invoke-Control (Shell-Control $Button '^(Account|Switch Telegram account)$' 'btn-me') $Window
    Invoke-Control (Shell-Control $Button '^Second fixture profile' '') $Window
    [void](Read-Marker 'switched')
    Wait-RenderedChat '22' '22002200220022002200220022002200'
    Open-FixtureChat
    Invoke-Control (Select-Fixture 'quit') $Window
    if ((Read-Marker 'quit-chunk').scope -ne '22002200220022002200220022002200') { throw 'New stage retained the old account scope' }
    $quit = Start-Process -FilePath $Shell -ArgumentList '--quit' -PassThru
    if (-not $quit.WaitForExit(30000) -or $quit.ExitCode -ne 0) { throw 'The actual window quit request failed' }
    if (-not $proc.WaitForExit(30000)) { throw 'The primary shell did not quit' }
    if (-not $core.WaitForExit(10000)) { throw 'The synthetic stage owner did not quit with its shell' }
    if (Test-Path (Join-Path $FixtureDir 'failed.json')) { throw 'The fixture received an unexpected send after Cancel or Quit' }
    Write-Host 'Actual Windows picker/WebView2/pipe: small single request, 33 bounded large frames and one SHA-256-confirmed finish, scoped Cancel/account switch, and Quit passed against the synthetic core.'
} finally {
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    if ($null -ne $core -and -not $core.HasExited -and $core.Path -eq $fixtureCore) {
        Stop-Process -InputObject $core -Force -ErrorAction SilentlyContinue
    }
}
