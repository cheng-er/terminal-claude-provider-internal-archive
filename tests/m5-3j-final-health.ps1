$ErrorActionPreference='Stop'
$jobRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$runParent=Join-Path $jobRoot 'm5/artifacts/runs'
$runPrefix=$runParent.Replace('\','/').ToLowerInvariant()+'/m5-3j-'
$remaining=@(Get-CimInstance Win32_Process | Where-Object {
 if($_.ProcessId -eq $PID -or -not $_.CommandLine){return $false}
 $command=$_.CommandLine.Replace('\','/').ToLowerInvariant()
 $command.Contains($runPrefix) -or $command -match 'm5/tests/m5-3j-(gates|proof|input-proof|report-s1)\.mjs'
} | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine)
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$temporary=@(
 foreach($runDirectory in Get-ChildItem -LiteralPath $runParent -Directory -Filter 'm5-3j-*'){
  if($runDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected linked run root'}
  Get-ChildItem -LiteralPath $runDirectory.FullName -Directory -Filter 'work-*' | Select-Object -ExpandProperty FullName
 }
 Get-ChildItem -LiteralPath (Join-Path $jobRoot 'm5/logs') -Directory -Filter 'm5-3j-*-tmp' | Select-Object -ExpandProperty FullName
 Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter 'm5-3j-*' | Select-Object -ExpandProperty FullName
)
$result=@{at=[DateTime]::UtcNow.ToString('o');remainingOwnedCount=$remaining.Count;remaining=$remaining;listenerCount=$listeners.Count;listeners=$listeners;temporaryCount=$temporary.Count;temporaryDirectories=$temporary;operation='read-only process/listener/owned temporary inventory; no process terminated';passed=($remaining.Count -eq 0 -and $listeners.Count -eq 0 -and $temporary.Count -eq 0)}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $jobRoot 'm5/logs/m5-3j-final-health.json') -Encoding UTF8
$result | ConvertTo-Json -Depth 6
if(-not $result.passed){exit 1}
