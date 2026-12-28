$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class NativeDpiProbe {
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint ex,string cls,string title,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
 [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
 [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hwnd);
 public static uint Measure(){
  IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
  if(previous==IntPtr.Zero) throw new InvalidOperationException("PMv2 context unavailable");
  try {
   IntPtr hwnd=CreateWindowEx(0,"STATIC","Disposable DPI measurement",0x80000000,10,10,100,100,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
   if(hwnd==IntPtr.Zero) throw new InvalidOperationException("Owned HWND creation failed");
   try { return GetDpiForWindow(hwnd); } finally { DestroyWindow(hwnd); }
  } finally { SetThreadDpiAwarenessContext(previous); }
 }
}
'@
$before=[NativeDpiProbe]::Measure()
Write-Host "DPI BEFORE $before session=$([Diagnostics.Process]::GetCurrentProcess().SessionId) interactive=$([Environment]::UserInteractive)"
if($before -eq 120){Write-Host 'Actual PMv2 HWND already 120 DPI'; exit 0}
if($before -ne 96){throw "Unexpected initial DPI $before; no scaling attempted"}
Start-Process 'ms-settings:display'
$root=[System.Windows.Automation.AutomationElement]::RootElement
$children=[System.Windows.Automation.TreeScope]::Children
$descendants=[System.Windows.Automation.TreeScope]::Descendants
$allCondition=[System.Windows.Automation.Condition]::TrueCondition
$window=$null
for($i=0;$i -lt 30 -and !$window;$i++){
  foreach($w in $root.FindAll($children,$allCondition)){
    if($w.Current.Name -eq 'Settings' -and !$w.Current.IsOffscreen){
      $proc=Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
      if($proc.ProcessName -in @('SystemSettings','ApplicationFrameHost')){$window=$w;break}
    }
  }
  if(!$window){Start-Sleep -Seconds 1}
}
if(!$window){throw 'BLOCKER: ordinary Windows Display Settings window unavailable in hosted session'}
$combos=$null
for($i=0;$i -lt 15;$i++){
  $elements=$window.FindAll($descendants,$allCondition)
  $combos=@($elements | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::ComboBox })
  $scales=@($combos | Where-Object { ($_.Current.Name -match '(?i)scale|scaling|size of text, apps') -or ($_.Current.AutomationId -match '(?i)scal(e|ing)') })
  if($scales.Count -eq 1){break}
  Start-Sleep -Seconds 1
}
$combos | ForEach-Object {Write-Host "Settings combobox name=$($_.Current.Name) id=$($_.Current.AutomationId) enabled=$($_.Current.IsEnabled)"}
if($scales.Count -ne 1){throw "BLOCKER: unique display-scale combobox not exposed (count=$($scales.Count)); no input sent"}
$scale=$scales[0]
if(!$scale.Current.IsEnabled){throw 'BLOCKER: scale control disabled; no workaround'}
$expand=$scale.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
$expand.Expand()
Start-Sleep -Seconds 2
$selection=@($scale.FindAll($descendants,$allCondition) | Where-Object {$_.Current.Name -match '^125%( \(Recommended\))?$' -and $_.Current.IsEnabled})
if($selection.Count -ne 1){throw "BLOCKER: exact enabled 125% option not uniquely exposed under scale (count=$($selection.Count)); no setting changed"}
$select=$selection[0].GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
$select.Select()
Write-Host 'Selected exact 125% option through ordinary Windows Display Settings on disposable runner'
for($i=0;$i -lt 20;$i++){
  Start-Sleep -Seconds 1
  $dpi=[NativeDpiProbe]::Measure()
  Write-Host "DPI AFTER $dpi"
  if($dpi -eq 120){Write-Host 'Actual per-monitor-aware HWND 120 DPI achieved; runner disposal restores state';exit 0}
}
throw 'BLOCKER: Windows did not expose actual 120 DPI in current session after ordinary selection. No sign-out, policy override, registry edit or emulation attempted.'
