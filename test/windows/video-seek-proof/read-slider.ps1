param(
    [Parameter(Mandatory=$true)][long]$Hwnd,
    [Parameter(Mandatory=$true)][int]$PidExpected
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$label = $env:UNO_FIXTURE_SEEK_LABEL
if ([string]::IsNullOrWhiteSpace($label)) {
    throw 'unexpected fictional slider label'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SeekProbeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint kind);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    public static bool OwnsForeground(IntPtr hwnd, uint expected) {
        uint actual;
        GetWindowThreadProcessId(hwnd, out actual);
        return actual == expected && GetAncestor(GetForegroundWindow(), 2) == hwnd;
    }
}
'@
$rootHwnd = [IntPtr]$Hwnd
$result = [ordered]@{ focusedOwnedSlider = $false; finalFocusStatus = 'not-queried'
    uiaValue = $null; uiaValueStatus = 'not-queried'
    uiaLegacyValue = $null; uiaLegacyValueStatus = 'not-queried'
    rangeValue = $null; rangeMinimum = $null; rangeMaximum = $null
    msaaValue = $null; msaaSupport = 'not-queried' }
if (-not [SeekProbeWindow]::OwnsForeground($rootHwnd, [uint32]$PidExpected)) {
    $result | ConvertTo-Json -Compress
    exit 0
}
$AE = [System.Windows.Automation.AutomationElement]
$root = $AE::FromHandle($rootHwnd)
$focus = $AE::FocusedElement
if ($null -eq $root -or $null -eq $focus) {
    $result | ConvertTo-Json -Compress
    exit 0
}
# The WebView renderer has its own PID. Prove membership in the owned shell
# subtree rather than rejecting it by expecting the shell PID on every element.
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$node = $focus
$belongs = $false
for ($depth = 0; $depth -lt 64 -and $null -ne $node; $depth++) {
    if ([System.Windows.Automation.Automation]::Compare($root, $node)) {
        $belongs = $true
        break
    }
    $node = $walker.GetParent($node)
}
$current = $focus.Current
$result.focusedOwnedSlider = ($belongs -and $current.HasKeyboardFocus -and
    -not $current.IsOffscreen -and $current.IsEnabled -and
    $current.ControlType -eq [System.Windows.Automation.ControlType]::Slider -and
    $current.Name -ceq $label)
if (-not $result.focusedOwnedSlider) {
    $result | ConvertTo-Json -Compress
    exit 0
}
$result.providerName = $current.Name
$result.providerRole = $current.ControlType.ProgrammaticName
$pattern = $null
try {
    if ($focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        $v = ([System.Windows.Automation.ValuePattern]$pattern).Current.Value
        if ($v -is [string]) {
            $result.uiaValue = $v
            $result.uiaValueStatus = 'present'
        } else { $result.uiaValueStatus = 'unverifiable-type' }
    } else { $result.uiaValueStatus = 'unsupported' }
} catch {
    $result.uiaValueStatus = 'helper-error'
    $result.valueError = $_.Exception.GetType().Name
}
$pattern = $null
if ($focus.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern)) {
    $range = ([System.Windows.Automation.RangeValuePattern]$pattern).Current
    $result.rangeValue = $range.Value
    $result.rangeMinimum = $range.Minimum
    $result.rangeMaximum = $range.Maximum
}
# UIA_LegacyIAccessibleValuePropertyId = 30093 in UIAutomationClient.h.
# The managed UIA implementation may not register this ID; absence is recorded,
# not replaced with a DOM or numeric value.
try {
    $legacy = [System.Windows.Automation.AutomationProperty]::LookupById(30093)
    if ($null -eq $legacy) {
        # The managed helper could not name this property. This is NOT an
        # observation of native provider absence.
        $result.uiaLegacyValueStatus = 'not-registered'
    } else {
        $v = $focus.GetCurrentPropertyValue($legacy, $true)
        if ([object]::ReferenceEquals($v, $AE::NotSupported)) {
            $result.uiaLegacyValueStatus = 'unsupported'
        } elseif ($v -is [string]) {
            $result.uiaLegacyValue = $v
            $result.uiaLegacyValueStatus = 'present'
        } else {
            $result.uiaLegacyValueStatus = 'unverifiable-type'
        }
    }
} catch {
    $result.uiaLegacyValueStatus = 'helper-error'
    $result.legacyError = $_.Exception.GetType().Name
}

# Also read independent MSAA when available; it is not a substitute for UIA.
# This is a second OS provider, still not an assertion that a particular
# screen reader will speak it. It must resolve to the exact focused slider.
try {
    Add-Type -AssemblyName Accessibility
    Add-Type -ReferencedAssemblies @([Accessibility.IAccessible].Assembly.Location) -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;
public static class SeekProbeMsaa {
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }
    [DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromPoint(POINT pt,
        [MarshalAs(UnmanagedType.Interface)] out IAccessible acc,
        [MarshalAs(UnmanagedType.Struct)] out object child);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT pt);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint kind);
    public static string Read(int x, int y, IntPtr hwnd, string expectedName, out string support) {
        var pt = new POINT { X=x, Y=y };
        support = "unmatched";
        if (GetAncestor(WindowFromPoint(pt), 2) != hwnd) return null;
        object child;
        IAccessible acc;
        if (AccessibleObjectFromPoint(pt, out acc, out child) < 0 || acc == null) {
            support = "unavailable"; return null;
        }
        // ROLE_SYSTEM_SLIDER = 0x33; STATE_SYSTEM_FOCUSED = 0x4.
        if (!String.Equals(acc.get_accName(child), expectedName, StringComparison.Ordinal)
            || !(acc.get_accRole(child) is int) || (int)acc.get_accRole(child) != 0x33
            || !(acc.get_accState(child) is int) || (((int)acc.get_accState(child)) & 4) == 0)
            return null;
        support = "focused-owned-slider";
        return acc.get_accValue(child);
    }
}
'@
    $r = $current.BoundingRectangle
    if (-not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0) {
        [string]$support = ''
        $result.msaaValue = [SeekProbeMsaa]::Read([int]($r.X+$r.Width/2),
            [int]($r.Y+$r.Height/2), $rootHwnd, $label, [ref]$support)
        $result.msaaSupport = $support
    }
} catch { $result.msaaSupport = $_.Exception.GetType().Name }
# Provider calls can take time; foreground identity alone cannot exclude focus
# moving to a different element inside the same WebView2 window. Re-read
# current focus, compare its UIA runtime identity, and revalidate state.
try {
    $last = $AE::FocusedElement
    if (($null -ne $last) -and [System.Windows.Automation.Automation]::Compare($focus, $last)) {
        $final = $last.Current
        $result.focusedOwnedSlider = ($final.HasKeyboardFocus -and -not $final.IsOffscreen -and
            $final.IsEnabled -and $final.Name -ceq $label -and
            $final.ControlType -eq [System.Windows.Automation.ControlType]::Slider -and
            [SeekProbeWindow]::OwnsForeground($rootHwnd, [uint32]$PidExpected))
    } else {
        $result.focusedOwnedSlider = $false
    }
    $result.finalFocusStatus = if ($result.focusedOwnedSlider) { 'same-focused-owned-slider' } else { 'focus-changed' }
} catch {
    $result.focusedOwnedSlider = $false
    $result.finalFocusStatus = 'helper-error'
}
$result | ConvertTo-Json -Depth 5 -Compress
