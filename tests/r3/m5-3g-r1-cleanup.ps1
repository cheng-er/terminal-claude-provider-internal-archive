$ErrorActionPreference='Stop'
$taskRoot=[IO.Path]::GetFullPath($PSScriptRoot)
$homeRoot=[IO.Path]::GetFullPath((Join-Path $taskRoot '../../paseo-home-r4'))
$registry=[IO.Path]::GetFullPath((Join-Path $taskRoot 'sol-registry'))
$ownedRoots=@($homeRoot,(Join-Path $taskRoot '../../paseo-home-r4'),$registry,(Join-Path $taskRoot 'browser-profile-m5-2-r4')) | ForEach-Object {$_.Replace('\','/').ToLowerInvariant()}
function Test-OwnedRoot([string]$cmd){
 $normalized=$cmd.Replace('\','/').ToLowerInvariant()
 foreach($ownedRoot in $ownedRoots){if($normalized.Contains($ownedRoot)){return $true}}
 return $false
}
$all=@(Get-CimInstance Win32_Process)
$targets=@{}
# Explicit r4 home/registry/browser paths identify only this invocation's roots.
foreach($p in $all){
 if($p.ProcessId -eq $PID -or -not $p.CommandLine -or $p.Name -notin @('node.exe','Paseo.exe','msedge.exe')){continue}
 $cmd=$p.CommandLine.Replace('\','/')
 if((Test-OwnedRoot $cmd)){$targets[[int]$p.ProcessId]=$p}
}
for($i=0;$i -lt 12;$i++){foreach($p in $all){if($targets.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $targets[[int]$p.ParentProcessId].CreationDate){$targets[[int]$p.ProcessId]=$p}}}
$receipt=Join-Path $taskRoot '../../logs/m5-3g-r1-cleanup-targets.json'
$targets.Values | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 -LiteralPath $receipt
# Graceful owner stop first, verifying the exact process and registry.
$lock=Join-Path $registry 'coordinator.lock'
if(Test-Path -LiteralPath $lock){
 $lease=Get-Content -Raw -Encoding UTF8 -LiteralPath $lock | ConvertFrom-Json
 $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$($lease.pid)"
 if($owner){
  if(-not $targets.ContainsKey([int]$owner.ProcessId) -or $owner.CreationDate -ne $targets[[int]$owner.ProcessId].CreationDate -or -not $owner.CommandLine.Contains('coordinator.mjs')){throw 'Unverified owner'}
  [IO.File]::WriteAllText((Join-Path $registry 'stop-request.json'),(@{token=$lease.token}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  for($i=0;$i -lt 100 -and (Test-Path -LiteralPath $lock);$i++){Start-Sleep -Milliseconds 100}
 }
}
if(Get-NetTCPConnection -LocalPort 6960 -State Listen -ErrorAction SilentlyContinue){& (Join-Path $taskRoot 'm5-3g-r1-stop-daemon.ps1')}
# Hooks can spawn a replacement coordinator while the daemon is shutting down.
# Include those new owned roots and descendants after lifecycle shutdown as well.
$all=@(Get-CimInstance Win32_Process)
foreach($p in $all){
 if($p.ProcessId -eq $PID -or -not $p.CommandLine -or $p.Name -notin @('node.exe','Paseo.exe','msedge.exe')){continue}
 $cmd=$p.CommandLine.Replace('\','/')
 if((Test-OwnedRoot $cmd)){$targets[[int]$p.ProcessId]=$p}
}
for($i=0;$i -lt 12;$i++){foreach($p in $all){if($targets.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $targets[[int]$p.ParentProcessId].CreationDate){$targets[[int]$p.ProcessId]=$p}}}
$targets.Values | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 -LiteralPath $receipt
$stopped=@()
foreach($p in @($targets.Values|Sort-Object CreationDate -Descending)){
 $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
 if($current -and $current.CreationDate -eq $p.CreationDate){Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop;$stopped+=$p.ProcessId}
}
Start-Sleep -Seconds 1
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$remaining=@(Get-CimInstance Win32_Process | Where-Object {
 if($_.Name -notin @('node.exe','Paseo.exe','msedge.exe') -or -not $_.CommandLine){return $false}
 $cmd=$_.CommandLine.Replace('\','/')
 ($targets.ContainsKey([int]$_.ProcessId) -and $_.CreationDate -eq $targets[[int]$_.ProcessId].CreationDate) -or (Test-OwnedRoot $cmd)
})
$result=@{at=[DateTime]::UtcNow.ToString('o');listenerCount=$listeners.Count;listeners=$listeners;remainingOwnedCount=$remaining.Count;stoppedCount=$stopped.Count;stopped=$stopped}
$result | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $taskRoot '../../logs/m5-3g-r1-cleanup.json')
if($listeners.Count -or $remaining.Count){throw 'cleanup incomplete'}
Write-Output "listeners=0 remainingOwned=0 stopped=$($stopped.Count)"
