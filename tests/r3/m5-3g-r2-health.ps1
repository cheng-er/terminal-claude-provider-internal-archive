$ErrorActionPreference='Stop'
$taskRoot=[IO.Path]::GetFullPath($PSScriptRoot)
$jobM5=[IO.Path]::GetFullPath((Join-Path $taskRoot '../..'))
$runtimeRoots=@((Join-Path $jobM5 'stage/terminal-chat'),(Join-Path $jobM5 'paseo-home-r4'),(Join-Path $taskRoot '../../paseo-home-r4'),(Join-Path $taskRoot 'sol-registry'),(Join-Path $taskRoot 'browser-profile-m5-2-r4'),(Join-Path $taskRoot 'fake-claude.mjs'),(Join-Path $taskRoot 'r2-hook-web.mjs')) | ForEach-Object {$_.Replace('\','/').ToLowerInvariant()}
$tracked=@{}
$receipt=Join-Path $taskRoot '../../logs/m5-3g-r2-cleanup-targets.json'
if(Test-Path -LiteralPath $receipt){
 $items=Get-Content -Raw -Encoding UTF8 -LiteralPath $receipt|ConvertFrom-Json
 foreach($item in $items){
 $created=if([string]$item.CreationDate -match '^/Date\((\d+)\)/$'){[DateTimeOffset]::FromUnixTimeMilliseconds([int64]$Matches[1]).UtcDateTime}else{[DateTime]$item.CreationDate}
 $tracked[[int]$item.ProcessId]=$created
}}
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$all=@(Get-CimInstance Win32_Process)
$remaining=@($all|Where-Object {
 if($tracked.ContainsKey([int]$_.ProcessId) -and $_.CreationDate.ToUniversalTime() -eq $tracked[[int]$_.ProcessId]){return $true}
 if($_.Name -notin @('node.exe','Paseo.exe','msedge.exe') -or -not $_.CommandLine){return $false}
 $cmd=$_.CommandLine.Replace('\','/').ToLowerInvariant()
 foreach($runtimeRoot in $runtimeRoots){if($cmd.Contains($runtimeRoot)){return $true}}
 return $false
}|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine)
# The parent dispatch's --prompt-file mentions this job, but is not a process
# started by this worker. Retain it as evidence and never terminate it.
$callers=@($all|Where-Object {$_.CommandLine -and $_.CommandLine.Contains('paseo-dispatch.mjs') -and $_.CommandLine.Replace('\','/').ToLowerInvariant().Contains($jobM5.Replace('\','/').ToLowerInvariant()+'/')}|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine)
$result=@{at=[DateTime]::UtcNow.ToString('o');listenerCount=$listeners.Count;listeners=$listeners;remainingOwnedCount=$remaining.Count;remaining=$remaining;externalTaskCallers=$callers}
$result|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 (Join-Path $taskRoot '../../logs/m5-3g-r2-health.json')
if($listeners.Count -or $remaining.Count){throw 'Final health incomplete'}
Write-Output 'listeners=0 remainingOwned=0'
