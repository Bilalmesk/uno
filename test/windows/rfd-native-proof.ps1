$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class NativeProbeWindow {
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd,uint command);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback,IntPtr l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int capacity);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int capacity);
 static string Title(IntPtr h) {var s=new StringBuilder(512);GetWindowText(h,s,s.Capacity);return s.ToString();}
 public static IntPtr Find(uint pid,string title) {IntPtr found=IntPtr.Zero;EnumWindows((h,l)=>{uint actual;GetWindowThreadProcessId(h,out actual);if(actual!=pid||!IsWindowVisible(h)||!String.Equals(Title(h),title,StringComparison.Ordinal))return true;found=h;return false;},IntPtr.Zero);return found;}
 public static string Describe(uint pid){var rows=new List<string>();EnumWindows((h,l)=>{uint actual;GetWindowThreadProcessId(h,out actual);if(actual!=pid)return true;var kind=new StringBuilder(128);GetClassName(h,kind,kind.Capacity);rows.Add(String.Format("hwnd={0} visible={1} owner={2} class={3} title={4}",h,IsWindowVisible(h),GetWindow(h,4),kind.ToString(),Title(h)));return true;},IntPtr.Zero);return String.Join(" | ",rows);}

}
"@
$root = Join-Path $env:RUNNER_TEMP ("Uno RFD fixture " + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $root | Out-Null
$folder = (New-Item -ItemType Directory -Path (Join-Path $root 'folder choice')).FullName
$picked = Join-Path $root 'picked.txt'
Set-Content -LiteralPath $picked -Value 'SYNTHETIC ONLY'
$save = Join-Path $root 'Uno video 42.mp4'
$report = Join-Path $root 'receipt.json'
$exe = Join-Path $PWD 'shell/target/release/examples/rfd_native_probe.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Probe executable was not built' }
$p = Start-Process -FilePath $exe -ArgumentList @(('"{0}"' -f $root), ('"{0}"' -f $report)) -PassThru
Write-Host ("Interactive=" + [Environment]::UserInteractive + " probe PID=" + $p.Id + " session=" + $p.SessionId + " runner session=" + (Get-Process -Id $PID).SessionId)
function Find-Top([string]$name, [int]$seconds=30) {
  $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
  do {
    $h=[NativeProbeWindow]::Find([uint32]$p.Id,$name)
    if($h -ne [IntPtr]::Zero) {
      $el=[System.Windows.Automation.AutomationElement]::FromHandle($h)
      if($null -ne $el -and $el.Current.ProcessId -eq $p.Id) {return $el}
    }
    if ($p.HasExited) {throw "Probe exited before native window '$name'"}
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $deadline)
  Write-Host ('OWNED WINDOWS ' + [NativeProbeWindow]::Describe([uint32]$p.Id))
  $stage=Join-Path $root 'receipt.stage'; if(Test-Path -LiteralPath $stage){Write-Host ('PROBE STAGE ' + (Get-Content -Raw -LiteralPath $stage))}else{Write-Host 'PROBE STAGE not reached'}
  throw "Exact probe-owned visible native window '$name' unavailable in hosted desktop"
}
function Find-Button($dialog,[string]$name) {
  $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
  $buttons = $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
  $hits = @()
  foreach ($b in $buttons) {
    $n = $b.Current.Name.Replace('&','').Trim()
    if ($n -ceq $name -and $b.Current.IsEnabled -and !$b.Current.IsOffscreen) {$hits += $b}
  }
  Write-Host ("Visible native buttons: " + (($buttons | ForEach-Object { $_.Current.Name }) -join ', '))
  if ($hits.Count -ne 1) { throw "Expected one enabled visible '$name'; got $($hits.Count)" }
  return $hits[0]
}
function Invoke-Button($button) {
  $pattern = $null
  if (!$button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {throw 'Native button has no InvokePattern'}
  ([System.Windows.Automation.InvokePattern]$pattern).Invoke()
}
function Wait-Receipt([int]$count) {
  $deadline=[DateTime]::UtcNow.AddSeconds(20)
  do {
    if (Test-Path -LiteralPath $report) {
      try {$rows=@(Get-Content -Raw -LiteralPath $report | ConvertFrom-Json); if($rows.Count -ge $count) {return $rows[$count-1]}} catch {}
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "No native result receipt $count"
}
$cases = @(
  @{title='Uno RFD proof open choose';button='Open';expected=$picked},
  @{title='Uno RFD proof open cancel';button='Cancel';expected=$null},
  @{title='Uno RFD proof save choose';button='Save';expected=$save},
  @{title='Uno RFD proof save cancel';button='Cancel';expected=$null},
  @{title='Uno RFD proof folder choose';button='Select Folder';expected=$folder},
  @{title='Uno RFD proof folder cancel';button='Cancel';expected=$null},
  @{title='Uno RFD proof message yes';button='Yes';expected='Yes'},
  @{title='Uno RFD proof message no';button='No';expected='No'}
)
try {
  $parent = Find-Top 'Uno RFD quarantine parent'
  $parentHandle=[IntPtr]$parent.Current.NativeWindowHandle
  for($i=0;$i -lt $cases.Count;$i++) {
    $case=$cases[$i]
    $dialog=Find-Top $case.title
    $handle=[IntPtr]$dialog.Current.NativeWindowHandle
    $owner=[NativeProbeWindow]::GetWindow($handle,4)
    Write-Host "NATIVE title='$($case.title)' hwnd=$handle owner=$owner parent=$parentHandle PID=$($p.Id)"
    if($owner -ne $parentHandle){throw "Native dialog is not owned by probe parent"}
    $button=Find-Button $dialog $case.button
    Invoke-Button $button
    $receipt=Wait-Receipt ($i+1)
    Write-Host ("RESULT " + ($receipt | ConvertTo-Json -Compress))
    if($receipt.case -cne $case.title){throw "Receipt case mismatch"}
    if($null -eq $case.expected) {if($null -ne $receipt.result){throw "Cancel unexpectedly returned a path"}}
    elseif(![String]::Equals([string]$receipt.result,[string]$case.expected,[StringComparison]::OrdinalIgnoreCase)){throw "Unexpected selection '$($receipt.result)' expected '$($case.expected)'"}
  }
  if(!$p.WaitForExit(15000)){throw 'Probe did not exit'}
  if($p.ExitCode -ne 0){throw "Probe exit code $($p.ExitCode)"}
  if(Test-Path -LiteralPath $save){throw 'Save picker created a file unexpectedly'}
  Write-Host 'PASS eight real owned native windows; exact dummy selections and cancellations, no saved file created.'
} finally {
  if(!$p.HasExited){Stop-Process -Id $p.Id -Force}
  if(Test-Path -LiteralPath $report){Get-Content -Raw -LiteralPath $report | Write-Host}
}
