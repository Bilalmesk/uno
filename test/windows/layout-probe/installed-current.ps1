$ErrorActionPreference='Stop'
$sha='4c4c182d0c33fbcf2e3da07bd0a4b1f95cfceab0'
if ((git rev-parse HEAD^) -ne $sha) { throw 'Wrong proof parent' }
$run='52247349705'
$root=(New-Item -ItemType Directory -Force out/installed-layout).FullName
$artifactRoot=(New-Item -ItemType Directory -Force "$env:RUNNER_TEMP/uno-exact-ci").FullName
function FetchArtifact($id,$want,$dest) {
 $meta=gh api "repos/$env:GITHUB_REPOSITORY/actions/artifacts/$id" | ConvertFrom-Json
 if ($LASTEXITCODE -ne 0 -or $meta.expired -or $meta.workflow_run.head_sha -ne $sha -or [string]$meta.workflow_run.id -ne $run -or $meta.digest -ne "sha256:$want") { throw "Artifact metadata mismatch $id" }
 $zip=Join-Path $artifactRoot "$id.zip"
 cmd /c "gh api repos/$env:GITHUB_REPOSITORY/actions/artifacts/$id/zip > `"$zip`""
 if ($LASTEXITCODE -ne 0) { throw "Artifact download unavailable $id" }
 $got=(Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
 if ($got -ne $want) { throw "Artifact archive digest mismatch $id got=$got" }
 Write-Host "EXACT ARTIFACT $id sha256=$got run=$run commit=$sha"
 Expand-Archive -LiteralPath $zip -DestinationPath $dest
}
$dist=Join-Path $artifactRoot dist
$manifestDir=Join-Path $artifactRoot manifest
$shellDir=Join-Path $artifactRoot shell
FetchArtifact 18031051212 '454756a0feb524df57214c48079324b3bdf45414f20facbf4ab264b792aa4f40' $dist
FetchArtifact 18029674429 'c9744a51ea70a98f965df4e739be1f51bf70502399fa403857a325b4ecb8c625' $manifestDir
FetchArtifact 18030686985 '9527005d6c66941b1e92cc0bb3863f1aca06a41c71966fbeec1a60d30cc3a654' $shellDir
$manifest=Get-Content (Join-Path $manifestDir release-manifest.txt)
if ($manifest -notcontains "commit: $sha" -or $manifest -notcontains "run: https://github.com/$env:GITHUB_REPOSITORY/actions/runs/$run") { throw 'Manifest provenance mismatch' }
$manifest | Tee-Object -FilePath (Join-Path $root manifest.txt)
foreach($f in @('Uno-Setup-0.1.80.exe','uno-0.1.80-x64.msi')) {
 $line=@($manifest | Where-Object {$_ -match "^([0-9a-f]{64})\s+$([regex]::Escape($f))$"})
 if ($line.Count -ne 1 -or ($line[0] -split '\s+')[0] -ne (Get-FileHash (Join-Path $dist $f) -Algorithm SHA256).Hash.ToLowerInvariant()) { throw "Manifest file mismatch $f" }
}
$installDir=Join-Path $env:LOCALAPPDATA Uno
if ((Test-Path $installDir) -or (Test-Path (Join-Path $env:APPDATA 'uno'))) { throw 'Runner install or profile path not clean' }
$setup=Start-Process -FilePath (Join-Path $dist 'Uno-Setup-0.1.80.exe') -ArgumentList '/quiet','/log',(Join-Path $root install.log) -Wait -PassThru
if ($setup.ExitCode) { throw "Setup exit $($setup.ExitCode)" }
$expectedShell=@(Get-ChildItem $shellDir -Recurse -Filter uno-shell.exe)
if($expectedShell.Count -ne 1){throw 'Expected one exact shell artifact'}
foreach($pair in @(@($expectedShell[0].FullName,(Join-Path $installDir uno-shell.exe)), @((Join-Path $dist uno.exe),(Join-Path $installDir uno.exe)))) {
 $a=(Get-FileHash $pair[0] -Algorithm SHA256).Hash
 $b=(Get-FileHash $pair[1] -Algorithm SHA256).Hash
 if ($a -ne $b) {throw "Installed binary differs $($pair[1])"}
 Write-Host "INSTALLED BYTE IDENTITY $($pair[1]) $b"
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class InstalledDpi {
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd,IntPtr z,int x,int y,int w,int h,uint flags);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd,int how);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
}
'@
function Observe($dpi){
 $p=Start-Process -FilePath (Join-Path $installDir uno-shell.exe) -PassThru
 try {
  $hwnd=[IntPtr]::Zero
  $deadline=[DateTime]::Now.AddSeconds(50)
  while([DateTime]::Now -lt $deadline) {
   Start-Sleep -Milliseconds 250
   $p.Refresh()
   if($p.HasExited){throw "Installed shell exited $($p.ExitCode)"}
   $hwnd=$p.MainWindowHandle
   if($hwnd -ne [IntPtr]::Zero){break}
  }
  if($hwnd -eq [IntPtr]::Zero){throw 'Installed shell has no native window'}
  Start-Sleep -Seconds 4
  $prev=[InstalledDpi]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
  if($prev -eq [IntPtr]::Zero){throw 'PMv2 unavailable'}
  try {
   [uint32]$owner=0
   [void][InstalledDpi]::GetWindowThreadProcessId($hwnd,[ref]$owner)
   if($owner -ne $p.Id){throw 'Window owner mismatch'}
   $actual=[InstalledDpi]::GetDpiForWindow($hwnd)
   if($actual -ne $dpi){throw "Actual shipping HWND dpi=$actual expected=$dpi"}
   [void][InstalledDpi]::ShowWindow($hwnd,9)
   if(![InstalledDpi]::SetWindowPos($hwnd,[IntPtr]::Zero,0,0,1366,768,0x0044)){throw 'Resize refused'}
   [void][InstalledDpi]::SetForegroundWindow($hwnd)
   Start-Sleep -Seconds 3
   $r=[InstalledDpi+RECT]::new();$c=[InstalledDpi+RECT]::new()
   if(![InstalledDpi]::GetWindowRect($hwnd,[ref]$r) -or ![InstalledDpi]::GetClientRect($hwnd,[ref]$c)){throw 'Bounds unavailable'}
   if (($r.Right-$r.Left) -ne 1366 -or ($r.Bottom-$r.Top) -ne 768){throw 'Requested physical outer bounds not accepted'}
   $items=@()
   $readyDeadline=[DateTime]::Now.AddSeconds(45)
   do {
    $uia=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $items=@($uia.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)|ForEach-Object { [pscustomobject]@{name=$_.Current.Name;type=$_.Current.ControlType.ProgrammaticName;offscreen=$_.Current.IsOffscreen} })
    if($items.Count -gt 0){break}
    Start-Sleep -Milliseconds 500
   }while([DateTime]::Now -lt $readyDeadline)
   if($items.Count -eq 0){throw 'Installed visible accessible content did not become ready in 45 seconds'}
   Write-Host "Accessible types: $($items.type -join ', ')"
   Write-Host "UIA signed-out visible names: $((@($items | Where-Object {!$_.offscreen -and $_.name}) | Select-Object -ExpandProperty name) -join ' | ')"
   # Fresh empty runner; do not submit login or use personal data.
   $rec=[ordered]@{dpi=$actual;physicalOuter=@(($r.Right-$r.Left),($r.Bottom-$r.Top));physicalClient=@(($c.Right-$c.Left),($c.Bottom-$c.Top));pid=$p.Id;title=$p.MainWindowTitle;uia=$items;rendererDpr='unavailable by design: production shell no debugger';scope='ordinary signed-out installed shell only'}
   $rec|ConvertTo-Json -Depth 6|Set-Content (Join-Path $root "installed-$dpi.json")
   Write-Host "ACTUAL INSTALLED DPI=$actual OUTER=$($rec.physicalOuter -join 'x') CLIENT=$($rec.physicalClient -join 'x') UIA=$($items.Count)"
   $bmp=[System.Drawing.Bitmap]::new(1366,768)
   $graphics=[System.Drawing.Graphics]::FromImage($bmp)
   try {$graphics.CopyFromScreen($r.Left,$r.Top,0,0,$bmp.Size);$bmp.Save((Join-Path $root "installed-$dpi.png"))} finally {$graphics.Dispose();$bmp.Dispose()}
  }finally{[void][InstalledDpi]::SetThreadDpiAwarenessContext($prev)}
 }finally{
  $quit=Start-Process -FilePath (Join-Path $installDir uno-shell.exe) -ArgumentList '--quit' -Wait -PassThru
  if($quit.ExitCode -ne 0 -or !$p.WaitForExit(30000)){throw 'Installed shell did not retire through normal quit'}
 }
}
Observe 96
pwsh -NoProfile -File test/windows/layout-probe/dpi-feasibility.ps1
if($LASTEXITCODE -ne 0){throw 'Ordinary DPI scale proof unavailable'}
Observe 120
Write-Host 'SIGNED-OUT INSTALLED SHELL ONLY: no synthetic chat fixture, no CDP/DPR, no upgrade or beta claim'
