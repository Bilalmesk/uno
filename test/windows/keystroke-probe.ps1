# Does a browser key reach the engine on the installed window?
#
# The shell turns off WebView2's browser accelerators and its default context
# menu per webview (install_desktop_policy in shell/src/main.rs). A code-level
# check pins those two calls; this is the other half, the one that presses the
# keys and looks at what happened.
#
# What makes it possible: the shell already has a probe feature that opens a
# loopback debugger on the page (UNO_DEV_PROBE + UNO_DEV_PROBE_PORT), which the
# close probe uses. That is how a reload and a page-side contextmenu can be
# seen at all - the shipped build deliberately carries no debugger, so nothing
# outside the process can observe either.
#
# What it proves, key by key:
# Every key is also counted by a keydown listener in the page, and the shell
# window has to hold the focus before anything is pressed. Without those two,
# a key that went to another window would leave navigations=0 and dialogs=0 and
# every check would pass while proving nothing - the test would have passed
# before the fix as well.
#
#   Ctrl+R    a reload would show as Page.frameNavigated after the first load.
#   Alt+Left  a back navigation would show the same way.
#   Ctrl+P    the print dialog is a Win32 dialog window; one appearing is the
#             engine acting on the key.
#   Right-click  the page's own contextmenu listener counts the click. If the
#             engine swallowed it for its default menu, the count stays zero.
#
# What it does not prove: that the keys are off in the first moments of a load,
# before the policy lands (see scripts/check-desktop-policy.py, which documents
# that window rather than closing it), and anything about a second webview,
# which the shell never creates.
#
# Usage: keystroke-probe.ps1 -Shell shell\target\release\uno-shell.exe [-Port 9333]

param(
  [Parameter(Mandatory = $true)][string]$Shell,
  [int]$Port = 9333
)

$ErrorActionPreference = 'Stop'
$failures = @()
function Check($label, $ok, $detail) {
  if ($ok) { Write-Host "PASS  $label  $detail" }
  else { Write-Host "FAIL  $label  $detail"; $script:failures += $label }
}

Add-Type -Namespace UnoKey -Name Native -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
[DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder name, int max);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int max);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
'@

function Get-TopWindows {
  # Every visible top-level window, with its class and title. The engine's print
  # dialog is a "#32770" dialog and its menu, when it draws one as a window, is
  # a "#32768" popup - so the class is what is being looked for, not the title.
  $found = New-Object System.Collections.ArrayList
  $cb = [UnoKey.Native+EnumProc]{
    param($hWnd, $lParam)
    if ([UnoKey.Native]::IsWindowVisible($hWnd)) {
      $cls = New-Object System.Text.StringBuilder 256
      [void][UnoKey.Native]::GetClassName($hWnd, $cls, 256)
      $len = [UnoKey.Native]::GetWindowTextLength($hWnd)
      $txt = New-Object System.Text.StringBuilder ([Math]::Max(1, $len + 1))
      [void][UnoKey.Native]::GetWindowText($hWnd, $txt, $txt.Capacity)
      [void]$found.Add([pscustomobject]@{ Handle = $hWnd; Class = $cls.ToString(); Title = $txt.ToString() })
    }
    return $true
  }
  [void][UnoKey.Native]::EnumWindows($cb, [IntPtr]::Zero)
  return $found
}

function Send-Keys([byte[]]$keys) {
  foreach ($vk in $keys) {
    if ($vk -eq 0xFF) { [UnoKey.Native]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero); continue }
    if ($vk -eq 0xFE) { [UnoKey.Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); continue }
    if ($vk -eq 0xFD) { [UnoKey.Native]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); continue }
    if ($vk -eq 0xFC) { [UnoKey.Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); continue }
    [UnoKey.Native]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
    [UnoKey.Native]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
  }
}

# ---- the debugger the shell opens for a probe launch ----------------------
$env:UNO_DEV_PROBE = '1'
$env:UNO_DEV_PROBE_PORT = "$Port"
$log = Join-Path $env:APPDATA 'uno\uno.log'
Remove-Item $log -ErrorAction SilentlyContinue

$process = Start-Process -FilePath $Shell -PassThru
try {
  # Wait for the window and for the page to be up before anything is pressed.
  $deadline = (Get-Date).AddSeconds(90)
  $window = [IntPtr]::Zero
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $process.Refresh()
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { $window = $process.MainWindowHandle; break }
  }
  if ($window -eq [IntPtr]::Zero) { Write-Error 'the shell never opened a window'; exit 1 }

  $target = $null
  while ((Get-Date) -lt $deadline) {
    try {
      $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/list" -TimeoutSec 2
      $target = $targets | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
      if ($target) { break }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
  if (-not $target) { Write-Error 'the page never appeared on the probe debugger'; exit 1 }

  # ---- a small CDP client ------------------------------------------------
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait(10000) | Out-Null
  if ($ws.State -ne 'Open') { Write-Error "the debugger socket is $($ws.State)"; exit 1 }
  $script:nextId = 0
  $script:pending = @{}
  $script:navigations = 0
  $buffer = New-Object byte[] 65536
  # One receive at a time, and never abandoned: a second ReceiveAsync while one
  # is outstanding fails the socket, which is what made the first run of this
  # script time out on its very first call with no answer to Page.enable.
  $script:recv = $null

  function Read-One([int]$timeoutMs) {
    if ($null -eq $script:recv) {
      $script:recv = $ws.ReceiveAsync([ArraySegment[byte]]::new($buffer), [Threading.CancellationToken]::None)
    }
    if (-not $script:recv.Wait($timeoutMs)) { return $null }
    $count = $script:recv.Result.Count
    $script:recv = $null
    return [Text.Encoding]::UTF8.GetString($buffer, 0, $count)
  }

  function Read-Pending {
    # Drain whatever the socket has. A navigation event after the first load is
    # the engine reloading the page, and a response is stored for its caller.
    while ($true) {
      $text = Read-One 150
      if ($null -eq $text) { return }
      if (-not $text.Trim()) { continue }
      foreach ($line in ($text -split "`n")) {
        if (-not $line.Trim()) { continue }
        try { $msg = $line | ConvertFrom-Json } catch { continue }
        if ($msg.method -eq 'Page.frameNavigated') { $script:navigations++ }
        if ($msg.id) { $script:pending["$($msg.id)"] = $msg }
      }
    }
  }

  function Invoke-Cdp([string]$method, $params) {
    $script:nextId++
    $id = $script:nextId
    $payload = @{ id = $id; method = $method; params = $params } | ConvertTo-Json -Compress -Depth 8
    $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
    $ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, [Threading.CancellationToken]::None).Wait(5000) | Out-Null
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
      Read-Pending
      if ($script:pending.ContainsKey("$id")) { return $script:pending["$id"] }
      Start-Sleep -Milliseconds 50
    }
    throw "no answer to $method"
  }

  function Eval([string]$expression) {
    $r = Invoke-Cdp 'Runtime.evaluate' @{ expression = $expression; returnByValue = $true }
    if ($r.error) { throw "the page refused $expression : $($r.error.message)" }
    if ($r.result.exceptionDetails) { throw "the page threw on $expression : $($r.result.exceptionDetails.text)" }
    return $r.result.result.value
  }

  [void](Invoke-Cdp 'Page.enable' @{})
  Start-Sleep -Milliseconds 500
  Read-Pending
  $script:navigations = 0

  # The page counts its own contextmenu events; the engine swallowing the click
  # for its default menu is exactly what leaves this at zero.
  [void](Eval "window.__probeContextMenu = 0; document.addEventListener('contextmenu', function () { window.__probeContextMenu++; }, true); window.__probeKeys = {}; document.addEventListener('keydown', function (e) { var k = (e.ctrlKey ? 'ctrl+' : '') + (e.altKey ? 'alt+' : '') + String(e.key).toLowerCase(); window.__probeKeys[k] = (window.__probeKeys[k] || 0) + 1; }, true); 'armed'")
  Check 'the page is up and answers the debugger' ((Eval 'location.protocol') -ne $null) "protocol=$(Eval 'location.protocol')"

  # Focus first, and prove it. keybd_event goes to whatever window has focus, so
  # without this the keys can land in the console: nothing navigates, no dialog
  # opens, and every check below passes while proving nothing at all. A press of
  # ALT first is the documented way past the foreground lock a background
  # process is under.
  [void][UnoKey.Native]::SetForegroundWindow($window)
  Start-Sleep -Milliseconds 500
  if ([UnoKey.Native]::GetForegroundWindow() -ne $window) {
    [UnoKey.Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [UnoKey.Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 200
    [void][UnoKey.Native]::SetForegroundWindow($window)
  }
  $fgDeadline = (Get-Date).AddSeconds(5)
  while ((Get-Date) -lt $fgDeadline -and [UnoKey.Native]::GetForegroundWindow() -ne $window) {
    Start-Sleep -Milliseconds 200
  }
  $focused = ([UnoKey.Native]::GetForegroundWindow() -eq $window)
  Check 'the shell window has the focus before any key is pressed' $focused "foreground=$([UnoKey.Native]::GetForegroundWindow()) shell=$window"
  if (-not $focused) {
    Write-Error 'the keys would go to another window, so nothing below would mean anything'
    exit 1
  }
  # By handle, not by count: the runner already has a dialog-class window of
  # its own, so a count that starts at one can hide a second one appearing.
  # Whatever is there now is named, so a reader can see it is not ours.
  $beforeDialogs = @(Get-TopWindows | Where-Object { $_.Class -eq '#32770' })
  foreach ($d in $beforeDialogs) { Write-Host "note  a dialog-class window is already open before any key: handle=$($d.Handle) title='$($d.Title)'" }

  function Seen([string]$combo) {
    # How many times the page itself saw that combination. This is the
    # discriminator: a key that reached the app is a keydown in the DOM, and
    # only then does "nothing navigated" mean the engine refused to act.
    $keys = Eval 'window.__probeKeys'
    if ($null -eq $keys) { return 0 }
    $value = $keys.$combo
    if ($null -eq $value) { return 0 }
    return [int]$value
  }

  # ---- Ctrl+R ------------------------------------------------------------
  Send-Keys @(0xFD, 0x52, 0xFF)
  Start-Sleep -Seconds 3
  Read-Pending
  $seen = Seen 'ctrl+r'
  Check 'Ctrl+R reaches the app' ($seen -ge 1) "page keydowns=$seen"
  Check 'Ctrl+R does not reload the page' ($script:navigations -eq 0) "navigations=$($script:navigations)"

  # ---- Alt+Left ----------------------------------------------------------
  Send-Keys @(0xFC, 0x25, 0xFE)
  Start-Sleep -Seconds 2
  Read-Pending
  $seen = Seen 'alt+arrowleft'
  Check 'Alt+Left reaches the app' ($seen -ge 1) "page keydowns=$seen"
  Check 'Alt+Left does not navigate back' ($script:navigations -eq 0) "navigations=$($script:navigations)"

  # ---- Ctrl+P ------------------------------------------------------------
  Send-Keys @(0xFD, 0x50, 0xFF)
  Start-Sleep -Seconds 2
  $seen = Seen 'ctrl+p'
  Check 'Ctrl+P reaches the app' ($seen -ge 1) "page keydowns=$seen"
  $dialogs = @(Get-TopWindows | Where-Object { $_.Class -eq '#32770' })
  $new = @($dialogs | Where-Object { $h = $_.Handle; -not ($beforeDialogs | Where-Object { $_.Handle -eq $h }) })
  Check 'Ctrl+P does not open the engine print dialog' ($new.Count -eq 0) "new dialogs=$($new.Count) all=$($dialogs.Count) before=$($beforeDialogs.Count)"

  # ---- right-click -------------------------------------------------------
  $rect = New-Object UnoKey.Native+RECT
  [void][UnoKey.Native]::GetWindowRect($window, [ref]$rect)
  $x = [int](($rect.Left + $rect.Right) / 2)
  $y = [int](($rect.Top + $rect.Bottom) / 2)
  [void][UnoKey.Native]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 300
  [UnoKey.Native]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero)   # right down
  [UnoKey.Native]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)   # right up
  Start-Sleep -Seconds 2
  $menus = @(Get-TopWindows | Where-Object { $_.Class -eq '#32768' })
  $count = Eval 'window.__probeContextMenu'
  Check 'the right-click reaches the page rather than the engine menu' ([int]$count -ge 1) "page contextmenu count=$count"
  Check 'no engine menu window appeared' ($menus.Count -eq 0) "menu windows=$($menus.Count)"

  # Leave the page as it was found, so a second press is not measured against
  # a page the first one left in another state.
  [void](Eval "document.dispatchEvent(new KeyboardEvent('keyup')); 'done'")
}
finally {
  Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
  if (Test-Path $log) { Write-Host '--- the shell log, last 20 lines'; Get-Content $log | Select-Object -Last 20 }
}

if ($failures.Count) { Write-Error ("failed: " + ($failures -join ', ')); exit 1 }
Write-Host 'keystroke probe: every check passed'
