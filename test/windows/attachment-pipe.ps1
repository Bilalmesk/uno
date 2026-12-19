param(
    [Parameter(Mandatory)][string] $Shell,
    [Parameter(Mandatory)][string] $FixtureDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Text;
public static class AttachmentProbeWin32 {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint mode);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    public static uint ProcessOf(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extra);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    delegate bool WindowVisitor(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowVisitor visitor, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, WindowVisitor visitor, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern IntPtr SendPickerText(IntPtr hwnd, uint message, UIntPtr size, string text, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern IntPtr ReadPickerText(IntPtr hwnd, uint message, UIntPtr size, StringBuilder text, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);

    public const int FixtureWidth = 1000, FixtureHeight = 680;

    public static IntPtr FindShell(uint pid) {
        var matches = new List<IntPtr>();
        EnumWindows((hwnd, data) => {
            if (ProcessOf(hwnd) == pid && IsWindowVisible(hwnd) && GetAncestor(hwnd, 2) == hwnd) {
                var title = new StringBuilder(32);
                GetWindowText(hwnd, title, title.Capacity);
                if (title.ToString() == "Uno") matches.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return matches.Count == 1 ? matches[0] : IntPtr.Zero;
    }

    public static IntPtr[] VisibleChildren(IntPtr root) {
        var matches = new List<IntPtr>();
        EnumChildWindows(root, (hwnd, data) => {
            if (IsWindowVisible(hwnd) && GetAncestor(hwnd, 2) == root) matches.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return matches.ToArray();
    }

    static string WindowClass(IntPtr hwnd) {
        var name = new StringBuilder(64);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    public static IntPtr FindPicker(IntPtr shell, uint pid) {
        if (FindShell(pid) != shell) return IntPtr.Zero;
        var matches = new List<IntPtr>();
        EnumWindows((hwnd, data) => {
            if (hwnd != shell && ProcessOf(hwnd) == pid && IsWindowVisible(hwnd) && IsWindowEnabled(hwnd) &&
                GetAncestor(hwnd, 2) == hwnd && GetAncestor(hwnd, 3) == shell && WindowClass(hwnd) == "#32770") {
                var title = new StringBuilder(32);
                GetWindowText(hwnd, title, title.Capacity);
                if (title.ToString() == "Open") matches.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return matches.Count == 1 && GetForegroundWindow() == matches[0] ? matches[0] : IntPtr.Zero;
    }

    static IntPtr PickerControl(IntPtr picker, uint pid, string nativeClass, int id) {
        var matches = new List<IntPtr>();
        foreach (IntPtr hwnd in VisibleChildren(picker)) {
            if (ProcessOf(hwnd) != pid || !IsWindowEnabled(hwnd) || WindowClass(hwnd) != nativeClass) continue;
            // The common dialog may put 1148 on the edit or its combo
            // host. IDOK, however, belongs to the actual Open button.
            IntPtr current = hwnd;
            for (int depth = 0; current != picker && current != IntPtr.Zero && depth < 6; depth++) {
                if (GetDlgCtrlID(current) == id) { matches.Add(hwnd); break; }
                if (id == 1) break;
                current = GetAncestor(current, 1);
            }
        }
        return matches.Count == 1 ? matches[0] : IntPtr.Zero;
    }

    // Return null only after doing one real click on the verified IDOK.
    public static string SelectFixtureFile(IntPtr shell, uint pid, IntPtr picker, string dir, string label) {
        if (label != "small" && label != "large" && label != "cancel" && label != "quit")
            return "Unknown synthetic attachment label";
        string expected = System.IO.Path.Combine(dir, "fixture-" + label + ".bin");
        if (!System.IO.Path.IsPathRooted(expected) || !System.IO.File.Exists(expected))
            return "The expected synthetic attachment is absent";
        if (picker == IntPtr.Zero || FindPicker(shell, pid) != picker)
            return "The unique owned native Open picker is no longer foreground";
        IntPtr edit = PickerControl(picker, pid, "Edit", 1148);
        IntPtr open = PickerControl(picker, pid, "Button", 1);
        if (edit == IntPtr.Zero || open == IntPtr.Zero)
            return "The owned Open picker did not expose one native filename Edit and IDOK button";

        // WM_SETTEXT/WM_GETTEXT are bounded standard messages. Use neither
        // desktop keys nor clipboard, and compare the exact verified path.
        const uint bounded = 0x23; // block, abort if hung, error if destroyed
        UIntPtr result;
        if (FindPicker(shell, pid) != picker || PickerControl(picker, pid, "Edit", 1148) != edit ||
            SendPickerText(edit, 0x000C, UIntPtr.Zero, expected, bounded, 2000, out result) == IntPtr.Zero ||
            result == UIntPtr.Zero)
            return "The owned picker refused the synthetic filename";
        var actual = new StringBuilder(expected.Length + 2);
        if (FindPicker(shell, pid) != picker || PickerControl(picker, pid, "Edit", 1148) != edit ||
            ReadPickerText(edit, 0x000D, new UIntPtr((uint)actual.Capacity), actual, bounded, 2000, out result) == IntPtr.Zero ||
            result.ToUInt64() != (ulong)expected.Length || !string.Equals(actual.ToString(), expected, StringComparison.Ordinal))
            return "The owned picker did not return the exact synthetic filename";

        Rect rect;
        if (FindPicker(shell, pid) != picker || PickerControl(picker, pid, "Button", 1) != open ||
            !GetWindowRect(open, out rect)) return "The expected native IDOK button moved or disappeared";
        var point = new Point { X = (rect.Left + rect.Right) / 2, Y = (rect.Top + rect.Bottom) / 2 };
        if (WindowFromPoint(point) != open || !ClickScreenPoint(picker, point.X, point.Y))
            return "The foreground point did not hit the actual owned native Open button";
        return null;
    }

    static int Pixels(int css, uint dpi) { return (int)Math.Round(css * (double)dpi / 96); }

    public static bool FitStockViewport(IntPtr hwnd) {
        // Only the disposable automation thread changes DPI awareness. Work
        // in physical pixels, including when the shell is not at 100%.
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) return false;
        Rect outer, client;
        uint dpi = GetDpiForWindow(hwnd);
        if (dpi == 0 || !GetWindowRect(hwnd, out outer) || !GetClientRect(hwnd, out client)) return false;
        int w = Pixels(FixtureWidth, dpi) + outer.Right - outer.Left - client.Right;
        int h = Pixels(FixtureHeight, dpi) + outer.Bottom - outer.Top - client.Bottom;
        return SetWindowPos(hwnd, IntPtr.Zero, 8, 8, w, h, 0x14); // no z-order/activation change
    }

    static bool StockPoint(IntPtr hwnd, int x, int y, out Point point) {
        point = new Point();
        Rect rect;
        uint dpi = GetDpiForWindow(hwnd);
        if (dpi == 0 || !GetClientRect(hwnd, out rect) || GetForegroundWindow() != hwnd ||
            Math.Abs(rect.Right - Pixels(FixtureWidth, dpi)) > 1 ||
            Math.Abs(rect.Bottom - Pixels(FixtureHeight, dpi)) > 1) return false;
        point = new Point { X = Pixels(x, dpi), Y = Pixels(y, dpi) };
        return point.X >= 0 && point.Y >= 0 && point.X < rect.Right && point.Y < rect.Bottom &&
            ClientToScreen(hwnd, ref point) && GetAncestor(WindowFromPoint(point), 2) == hwnd;
    }

    public static bool ClickStockPoint(IntPtr hwnd, int x, int y) {
        Point point;
        return StockPoint(hwnd, x, y, out point) && ClickScreenPoint(hwnd, point.X, point.Y);
    }

    public static uint ReadStockPixel(IntPtr hwnd, int x, int y) {
        Point point;
        if (!StockPoint(hwnd, x, y, out point)) return uint.MaxValue;
        IntPtr dc = GetDC(IntPtr.Zero);
        if (dc == IntPtr.Zero) return uint.MaxValue;
        try { return GetPixel(dc, point.X, point.Y); }
        finally { ReleaseDC(IntPtr.Zero, dc); }
    }

    public static bool ClickScreenPoint(IntPtr hwnd, int x, int y) {
        var point = new Point { X = x, Y = y };
        if (GetForegroundWindow() != hwnd || GetAncestor(WindowFromPoint(point), 2) != hwnd ||
            !SetCursorPos(x, y) || GetForegroundWindow() != hwnd) return false;
        mouse_event(2, 0, 0, 0, IntPtr.Zero);
        mouse_event(4, 0, 0, 0, IntPtr.Zero);
        return true;
    }
}
'@
$AE = [System.Windows.Automation.AutomationElement]
$Button = [System.Windows.Automation.ControlType]::Button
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
function Find-ShellControl([string] $Name, [string] $Id = '') {
    # On a windowed WebView the accessibility provider can hang off a
    # renderer child instead of the frameless shell's automation element.
    foreach ($handle in (@($Window) + [AttachmentProbeWin32]::VisibleChildren($Window))) {
        try {
            $root = $AE::FromHandle($handle)
            if ($null -ne $root) {
                $element = Find-Control $root $Button $Name $Id
                if ($null -ne $element) { return $element }
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
    }
}
function Focus-FixtureShell {
    if ($proc.HasExited -or [AttachmentProbeWin32]::FindShell($proc.Id) -ne $Window) {
        throw 'The titled synthetic shell no longer owns this window'
    }
    if ([AttachmentProbeWin32]::GetForegroundWindow() -ne $Window) {
        [void][AttachmentProbeWin32]::SetForegroundWindow($Window)
    }
    if ([AttachmentProbeWin32]::GetForegroundWindow() -ne $Window) {
        throw 'Refused input outside the foreground synthetic shell'
    }
}
function Invoke-ShellAction([string] $Name, [string] $Id = '', [int] $X = -1, [int] $Y = -1, [string] $Keys = '') {
    Focus-FixtureShell
    $control = Find-ShellControl $Name $Id
    if ($null -ne $control) {
        Invoke-Control $control $Window
        return
    }
    # The Windows runner may expose no browser controls through UIA. Use
    # the stock 1000x680 layout or the existing modal's ordinary tab order.
    # Every operation is still confirmed by the synthetic core's exact receipts.
    Write-Host "Using owned Win32 input for Uno control $Name"
    if ($Keys) {
        [System.Windows.Forms.SendKeys]::SendWait($Keys)
    } elseif (-not [AttachmentProbeWin32]::ClickStockPoint($Window, $X, $Y)) {
        throw "No trustworthy stock-layout input point for Uno control $Name"
    }
}
function Invoke-Control($Control, [IntPtr] $Owner) {
    if ($Owner -ne $Window -and [AttachmentProbeWin32]::GetAncestor($Owner, 3) -ne $Window) {
        throw 'Refused to invoke a control outside the synthetic shell and its picker'
    }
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
    if (-not [AttachmentProbeWin32]::ClickScreenPoint($Owner, [int]$point.X, [int]$point.Y)) {
        throw 'Refused the automation point outside the foreground fixture window'
    }
}
function Open-FixtureChat([string] $Tag, [string] $Scope) {
    Invoke-ShellAction '(?:^|\s)Attachment Fixture Chat(?:$|\s)' -X 230 -Y 235
    $opened = Read-Marker "chat-opened-$Tag"
    if ($opened.scope -ne $Scope -or $opened.peer -ne 'user:7') { throw 'Opened the wrong fixture chat' }
}
function Select-Fixture([ValidateSet('small','large','cancel','quit')][string] $Label) {
    Focus-FixtureShell
    # Read one pixel inside the eventual Send button, with the fixture chat
    # still unobstructed. Never capture a screenshot or sample another window.
    $script:BeforeReview = [AttachmentProbeWin32]::ReadStockPixel($Window, 746, 520)
    Invoke-ShellAction '^Attach a file$' 'btn-attach' -X 500 -Y 640
    $picker = Wait-Proof 'the unique foreground native Open dialog owned by the fixture shell' {
        $handle = [AttachmentProbeWin32]::FindPicker($Window, $proc.Id)
        if ($handle -ne [IntPtr]::Zero) { $handle }
    }
    $failure = [AttachmentProbeWin32]::SelectFixtureFile($Window, $proc.Id, $picker, $FixtureDir, $Label)
    if ($failure) { throw $failure }
    Write-Host "Selected the exact synthetic $Label file through the owned native Open dialog"
    [void](Wait-Proof 'native picker closed and returned to the synthetic shell' {
        -not [AttachmentProbeWin32]::IsWindowVisible($picker) -and
            [AttachmentProbeWin32]::GetForegroundWindow() -eq $Window
    })
}
function Send-ReviewedFixture {
    Focus-FixtureShell
    $control = Find-ShellControl '^Send file$' 'attachment-send'
    if ($null -ne $control) {
        Invoke-Control $control $Window
        return
    }
    # The native picker has closed, but the stock review must also paint
    # before the sole physical click. Autofocus varies between openings.
    if ($script:BeforeReview -eq [uint32]::MaxValue) { throw 'Could not observe the open fixture chat before file selection' }
    [void](Wait-Proof 'the reviewed attachment visibly replaced the stock chat at Send' {
        $pixel = [AttachmentProbeWin32]::ReadStockPixel($Window, 746, 520)
        $pixel -ne [uint32]::MaxValue -and $pixel -ne $script:BeforeReview
    })
    Invoke-ShellAction '^Send file$' 'attachment-send' -X 711 -Y 520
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
        $candidate = [AttachmentProbeWin32]::FindShell($proc.Id)
        if ($candidate -ne [IntPtr]::Zero) { $candidate }
    }
    $core = Get-Process -Id (Read-Marker 'started').pid
    if ($core.Path -ne $fixtureCore) { $core = $null; throw 'The synthetic core did not start from its own directory' }
    if (-not [AttachmentProbeWin32]::FitStockViewport($Window)) { throw 'Could not fit the synthetic shell to its verified viewport' }
    Wait-RenderedChat '11' '11001100110011001100110011001100'
    Open-FixtureChat '11' '11001100110011001100110011001100'
    Select-Fixture 'small'
    Require-NoEarlyTransfer
    Send-ReviewedFixture
    if ((Read-Marker 'small').scope -ne '11001100110011001100110011001100') { throw 'Wrong scope for the small legacy request' }

    Select-Fixture 'large'
    Send-ReviewedFixture
    $result = Read-Marker 'completed'
    if ($result.size -ne 67108865 -or $result.chunks -ne 33 -or $result.sha256 -ne $expectedHash -or
        $result.scope -ne '11001100110011001100110011001100') { throw "Wrong native staging receipt: $($result | ConvertTo-Json -Compress)" }

    Select-Fixture 'cancel'
    Send-ReviewedFixture
    if ((Read-Marker 'cancel-chunk').received -ne 2097152) { throw 'No first chunk before cancellation' }
    Invoke-ShellAction '^Cancel$' 'attachment-cancel' -Keys '{ESC}'
    if ((Read-Marker 'canceled').scope -ne '11001100110011001100110011001100') { throw 'Cancel crossed account scope' }

    Invoke-ShellAction '^(Account|Switch Telegram account)$' 'btn-me' -X 33 -Y 645
    # The current profile receives focus when this dialog opens.
    Invoke-ShellAction '^Second fixture profile' -Keys '{TAB}{ENTER}'
    [void](Read-Marker 'switched')
    Wait-RenderedChat '22' '22002200220022002200220022002200'
    Open-FixtureChat '22' '22002200220022002200220022002200'
    Select-Fixture 'quit'
    Send-ReviewedFixture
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
