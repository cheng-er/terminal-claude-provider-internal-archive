$ErrorActionPreference='Stop'
$work=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$out=Join-Path $work 'artifacts/m6/integrated-ebb9'
$ledger=Get-Content -Raw -Encoding UTF8 (Join-Path $out 'resources.json')|ConvertFrom-Json
$root=Get-CimInstance Win32_Process -Filter ('ProcessId='+$ledger.ProcessId)
$recordDate=if($ledger.CreationDate -is [DateTime]){$ledger.CreationDate.ToUniversalTime()}elseif($ledger.CreationDate -match '^/Date\((\d+)\)/$'){[DateTimeOffset]::FromUnixTimeMilliseconds([long]$Matches[1]).UtcDateTime}else{throw 'Unrecognized ledger creation time'}
if($root -and (([DateTimeOffset]$root.CreationDate).ToUnixTimeMilliseconds() -ne ([DateTimeOffset]$recordDate).ToUnixTimeMilliseconds() -or $root.CommandLine -ne $ledger.CommandLine)){throw 'Daemon process identity differs; no cleanup'}
$all=@(Get-CimInstance Win32_Process)
$owned=@($all|Where-Object {$_.ProcessId -eq $ledger.ProcessId -and $_.ProcessId -ne 30336})
for($round=0;$round -lt 15;$round++){
 $ids=@($owned.ProcessId)
 $more=@($all|Where-Object {$_.ProcessId -ne 30336 -and $_.ProcessId -notin $ids -and $_.CreationDate.ToUniversalTime() -ge $recordDate -and $_.ParentProcessId -in $ids})
 if(-not $more.Count){break};$owned+=$more
}
$registry=Join-Path $work 'artifacts/m6/pty-registry'
$extra=@($all|Where-Object {$_.ProcessId -ne 30336 -and $_.ProcessId -notin @($owned.ProcessId) -and $_.CreationDate.ToUniversalTime() -ge $recordDate -and $_.CommandLine -and $_.CommandLine.Contains($work) -and ($_.CommandLine.Contains('stage\terminal-chat\coordinator.mjs') -or $_.CommandLine.Contains('stage\terminal-chat\managed-launcher.mjs') -or $_.CommandLine.Contains('tests\m6\fake-claude.mjs') -or $_.CommandLine.Contains('stage\terminal-chat\bridge.mjs'))})
$owned+=$extra
$evidence=@($owned|Select-Object ProcessId,ParentProcessId,CreationDate,@{n='Role';e={if($_.ProcessId -eq $ledger.ProcessId){'daemon'}elseif($_.CommandLine -match 'coordinator.mjs'){'coordinator'}elseif($_.CommandLine -match 'managed-launcher.mjs'){'launcher'}elseif($_.CommandLine -match 'fake-claude.mjs'){'fakeClaude'}else{'daemon descendant'}}})
[array]::Reverse($owned)
foreach($item in $owned){$now=Get-CimInstance Win32_Process -Filter ('ProcessId='+$item.ProcessId);if($now){if($now.CreationDate -ne $item.CreationDate -or $now.CommandLine -ne $item.CommandLine -or $now.ProcessId -eq 30336){throw 'Owned identity changed'};Stop-Process -Id $item.ProcessId -ErrorAction SilentlyContinue}}
Start-Sleep -Milliseconds 500
$survivors=@($owned|ForEach-Object {$item=$_;$now=Get-CimInstance Win32_Process -Filter ('ProcessId='+$item.ProcessId);if($now -and $now.CreationDate -eq $item.CreationDate -and $now.CommandLine -eq $item.CommandLine){$now.ProcessId}})
$ports=@(Get-NetTCPConnection -LocalPort 19660,19468,19662 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalPort,OwningProcess)
@{owned=$evidence;survivors=$survivors;listening=$ports;untouchedHistoricalPid=30336}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $out 'cleanup.json')
if($survivors.Count -or $ports.Count){throw 'Owned resource cleanup incomplete'}
Write-Output 'Owned processes stopped; isolation ports clear'
