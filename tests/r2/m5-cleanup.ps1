$ErrorActionPreference='Stop'
$taskRoot=[IO.Path]::GetFullPath($PSScriptRoot)
$stageRoot=[IO.Path]::GetFullPath((Join-Path $taskRoot '../../stage/terminal-chat'))
$isolatedHome=[IO.Path]::GetFullPath((Join-Path $taskRoot '../../paseo-home-r2'))
$all=@(Get-CimInstance Win32_Process)
$targets=@{}
foreach($p in $all){
 if($p.ProcessId -eq $PID -or -not $p.CommandLine -or $p.Name -notin @('node.exe','Paseo.exe','msedge.exe')){continue}
 $c=$p.CommandLine.Replace('\','/')
 if($c.Contains($taskRoot.Replace('\','/')) -or $c.Contains($stageRoot.Replace('\','/')) -or $c.Contains($isolatedHome.Replace('\','/'))){$targets[[int]$p.ProcessId]=$p}
}
for($i=0;$i -lt 8;$i++){foreach($p in $all){if($targets.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $targets[[int]$p.ParentProcessId].CreationDate){$targets[[int]$p.ProcessId]=$p}}}
$targets.Values | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $taskRoot '../../logs/m5-2-r2-cleanup-targets.json') -Encoding UTF8
$stopped=@()
foreach($p in @($targets.Values|Sort-Object CreationDate -Descending)){
 $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
 if($current -and $current.CreationDate -eq $p.CreationDate){Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop;$stopped+=$p.ProcessId}
}
Start-Sleep -Seconds 1
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$remaining=@(Get-CimInstance Win32_Process | Where-Object {$targets.ContainsKey([int]$_.ProcessId) -and $_.CreationDate -eq $targets[[int]$_.ProcessId].CreationDate})
$result=@{at=[DateTime]::UtcNow.ToString('o');ports=@(6960,18460);listenerCount=$listeners.Count;listeners=$listeners;remainingOwnedCount=$remaining.Count;stoppedCount=$stopped.Count;stopped=$stopped}
$result | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $taskRoot '../../logs/m5-2-r2-cleanup.json') -Encoding UTF8
if($listeners.Count -or $remaining.Count){throw 'cleanup incomplete'}
Write-Output "listeners=0 remainingOwned=0 stopped=$($stopped.Count)"
