param()
$ErrorActionPreference='Stop'
$m5Root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runsRoot=Join-Path $m5Root 'artifacts\runs'
$runs=@(Get-ChildItem -LiteralPath $runsRoot -Directory | Where-Object Name -Like 'm5-5b-*')
$ledger=@(foreach($run in $runs){foreach($file in @(Get-ChildItem -LiteralPath $run.FullName -File -Filter 'boundary-*.ndjson')){foreach($line in [IO.File]::ReadLines($file.FullName)){if(-not $line){continue};$entry=$line|ConvertFrom-Json;if($entry.type -eq 'process' -and $entry.pid){[PSCustomObject]@{pid=[int]$entry.pid;at=[DateTimeOffset]::Parse($entry.at).UtcDateTime;command=$entry.command;runRoot=$run.FullName}}}}})
$active=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -in @('node.exe','Paseo.exe','msedge.exe') -and $_.CommandLine})
$remaining=@(foreach($proc in $active){$normalized=$proc.CommandLine.Replace('\','/').ToLowerInvariant();$byPath=@($runs|Where-Object {$normalized.Contains($_.FullName.Replace('\','/').ToLowerInvariant()+'/')}).Count -gt 0;$byLedger=@($ledger|Where-Object {$_.pid -eq $proc.ProcessId -and $proc.CreationDate.ToUniversalTime() -ge $_.at.AddSeconds(-3) -and $proc.CreationDate.ToUniversalTime() -le $_.at.AddMilliseconds(50)}).Count -gt 0;$byController=$normalized.Contains('/tests/m5-5b-') -and $normalized.Contains($m5Root.Replace('\','/').ToLowerInvariant());if($byPath -or $byLedger -or $byController){$proc|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine}})
$listeners=@(Get-NetTCPConnection -State Listen -LocalPort 6960,18460 -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$work=@(foreach($run in $runs){Get-ChildItem -LiteralPath $run.FullName -Directory -Filter 'work-*' | ForEach-Object FullName})
$mutants=@(Get-ChildItem -LiteralPath (Join-Path $m5Root 'artifacts\snapshots') -Directory | Where-Object {Test-Path -LiteralPath (Join-Path $_.FullName '.m5-5b-mutation-owner.json')} | ForEach-Object FullName)
$out=[ordered]@{at=[DateTime]::UtcNow.ToString('o');operation='read-only final audit; no process terminated';runCount=$runs.Count;ledgerRecords=$ledger.Count;trackedPids=@($ledger.pid|Sort-Object -Unique).Count;remainingOwnedCount=$remaining.Count;remainingOwned=$remaining;listenerCount=$listeners.Count;listeners=$listeners;remainingWorkDirectories=$work;remainingMutantSnapshots=$mutants;ok=($remaining.Count -eq 0 -and $listeners.Count -eq 0 -and $work.Count -eq 0 -and $mutants.Count -eq 0)}
$file=Join-Path $m5Root 'logs\m5-5b-final-cleanup.json'
[IO.File]::WriteAllText($file,($out|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
if(-not $out.ok){throw 'Final process/listener/temp audit failed'}
Write-Output ($out|ConvertTo-Json -Depth 4 -Compress)
