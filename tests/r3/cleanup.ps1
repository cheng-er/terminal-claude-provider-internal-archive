$ErrorActionPreference='Stop'
$probeRoot=[IO.Path]::GetFullPath($PSScriptRoot)
$all=@(Get-CimInstance Win32_Process)
$receipts=@(Get-Content (Join-Path $probeRoot 'logs/processes.ndjson') -Encoding UTF8 | Where-Object {$_.Trim()} | ForEach-Object {$_|ConvertFrom-Json} | Where-Object {$_.ProcessId -and $_.CreationDate})
$targets=@{}
$reusedReceipts=@()
foreach($receipt in $receipts){
 $p=$all | Where-Object ProcessId -eq $receipt.ProcessId
 if($p){if($p.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fff') -ne $receipt.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fff')){$reusedReceipts+=$receipt.ProcessId;continue};if(-not $p.CommandLine.Contains($probeRoot)){throw 'receipt scope mismatch'};$targets[[int]$p.ProcessId]=$p}
}
foreach($p in $all){
 if($p.ProcessId -eq $PID -or -not $p.CommandLine -or $p.Name -notin @('node.exe','Paseo.exe','msedge.exe')){continue}
 $command=$p.CommandLine.Replace('\','/')
 if($command.Contains(($probeRoot+'/paseo-home').Replace('\','/')) -or $command.Contains(($probeRoot+'/browser-profile').Replace('\','/')) -or ($p.Name -eq 'node.exe' -and $command.Contains($probeRoot.Replace('\','/')) -and ($command -match '/m4/(web-server|fake-claude|fake-terminal)\.mjs' -or $command -match '/terminal-chat/coordinator\.mjs --registry '))){$targets[[int]$p.ProcessId]=$p}
}
for($i=0;$i -lt 8;$i++){foreach($p in $all){if($targets.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $targets[[int]$p.ParentProcessId].CreationDate){$targets[[int]$p.ProcessId]=$p}}}
$targets.Values | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $probeRoot 'logs/cleanup-targets.json') -Encoding UTF8
$stopped=@()
foreach($p in @($targets.Values|Sort-Object CreationDate -Descending)){
 $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
 if($current -and $current.CreationDate -eq $p.CreationDate){Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue;$stopped+=$p.ProcessId}
}
Start-Sleep -Seconds 1
$listeners=@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in @(6960,18460) | Select-Object LocalAddress,LocalPort,OwningProcess)
$remaining=@(Get-CimInstance Win32_Process | Where-Object {$targets.ContainsKey([int]$_.ProcessId) -and $_.CreationDate -eq $targets[[int]$_.ProcessId].CreationDate})
$result=@{at=[DateTime]::UtcNow.ToString('o');ports=@(6960,18460);listenerCount=$listeners.Count;listeners=$listeners;remainingOwnedCount=$remaining.Count;stoppedCount=$stopped.Count;stopped=$stopped;reusedReceiptPidsSkipped=$reusedReceipts}
$result | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $probeRoot 'logs/cleanup.json') -Encoding UTF8
if($listeners.Count -or $remaining.Count){throw 'cleanup incomplete'}

Write-Output "listeners=0 remainingOwned=0 stopped=$($stopped.Count)"
