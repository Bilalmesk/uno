$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
using System.Threading;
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
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,EnumProc callback,IntPtr l);
 [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,UIntPtr w,StringBuilder text,uint flags,uint timeout,out UIntPtr result);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent,IntPtr child);
 [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr info);
 [StructLayout(LayoutKind.Sequential)] public struct RECT {public int L,T,R,B;}
 [StructLayout(LayoutKind.Sequential)] public struct POINT {public int X,Y;}
 static string ButtonCaption(IntPtr h) {if(!IsWindowVisible(h))return "";var kind=new StringBuilder(64);GetClassName(h,kind,kind.Capacity);if(!String.Equals(kind.ToString(),"Button",StringComparison.OrdinalIgnoreCase))return "";var label=new StringBuilder(256);UIntPtr read;if(SendMessageTimeout(h,0x000D,new UIntPtr((uint)label.Capacity),label,2,250,out read)==IntPtr.Zero)return "";return label.ToString().Replace("&","").Trim();}
 public static string Buttons(IntPtr parent){var rows=new List<string>();EnumChildWindows(parent,(h,l)=>{var label=ButtonCaption(h);if(label.Length>0)rows.Add(label+" enabled="+IsWindowEnabled(h));return true;},IntPtr.Zero);return String.Join(", ",rows);}
 public static IntPtr[] FindButtons(IntPtr parent,string name,uint pid){var hits=new List<IntPtr>();EnumChildWindows(parent,(h,l)=>{uint actual;GetWindowThreadProcessId(h,out actual);if(actual==pid&&IsWindowEnabled(h)&&String.Equals(ButtonCaption(h),name,StringComparison.OrdinalIgnoreCase))hits.Add(h);return true;},IntPtr.Zero);return hits.ToArray();}
 public static bool ClickOwnedButton(IntPtr parent,IntPtr button,uint pid){uint ownerPid,buttonPid,foregroundPid;GetWindowThreadProcessId(parent,out ownerPid);GetWindowThreadProcessId(button,out buttonPid);RECT r;if(ownerPid!=pid||buttonPid!=pid||!IsChild(parent,button)||!IsWindowVisible(button)||!IsWindowEnabled(button)||!GetWindowRect(button,out r)||r.R<=r.L||r.B<=r.T)return false;SetForegroundWindow(parent);Thread.Sleep(150);GetWindowThreadProcessId(GetForegroundWindow(),out foregroundPid);if(foregroundPid!=pid)return false;var p=new POINT{X=(r.L+r.R)/2,Y=(r.T+r.B)/2};if(!SetCursorPos(p.X,p.Y))return false;Thread.Sleep(100);var hit=WindowFromPoint(p);if(hit!=button&&!IsChild(button,hit))return false;mouse_event(0x0002,0,0,0,UIntPtr.Zero);mouse_event(0x0004,0,0,0,UIntPtr.Zero);return true;}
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
  if($hits.Count -eq 1){return @{kind='uia';element=$hits[0]}}
  $h=[IntPtr]$dialog.Current.NativeWindowHandle
  $deadline=[DateTime]::UtcNow.AddSeconds(5)
  do {
    $found=@([NativeProbeWindow]::FindButtons($h,$name,[uint32]$p.Id))
    if($found.Count -eq 1){Write-Host ('Native child buttons: '+[NativeProbeWindow]::Buttons($h));return @{kind='native';parent=$h;handle=$found[0]}}
    Start-Sleep -Milliseconds 200
  }while([DateTime]::UtcNow -lt $deadline)
  Write-Host ('Native child buttons: '+[NativeProbeWindow]::Buttons($h))
  throw "Expected exact enabled visible '$name' in UIA or native controls; got $($found.Count)"
}
function Invoke-Button($button) {
  if($button.kind -eq 'native'){
    if(![NativeProbeWindow]::ClickOwnedButton($button.parent,$button.handle,[uint32]$p.Id)){throw 'Native button was not the exact visible foreground hit'}
    return
  }
  $pattern = $null
  if (!$button.element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {throw 'Native button has no InvokePattern'}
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
  @{title='Uno RFD proof folder choose';button='Select Folder';expected=$folder},
  @{title='Uno RFD proof folder cancel';button='Cancel';expected=$null},
  @{title='Uno RFD proof save choose';button='Save';expected=$save},
  @{title='Uno RFD proof save cancel';button='Cancel';expected=$null},
  @{title='Uno RFD proof open choose';button='Open';expected=$picked},
  @{title='Uno RFD proof open cancel';button='Cancel';expected=$null},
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
