$ErrorActionPreference='Stop'
$taskRoot=[IO.Path]::GetFullPath($PSScriptRoot)
$scope=[IO.Path]::GetFullPath((Join-Path $taskRoot '../..')).Replace('\','/').ToLowerInvariant()+'/'
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess)
$remaining=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe','Paseo.exe','msedge.exe') -and $_.CommandLine -and $_.CommandLine.Replace('\','/').ToLowerInvariant().Contains($scope) } | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine)
$result=@{at=[DateTime]::UtcNow.ToString('o');listenerCount=$listeners.Count;listeners=$listeners;remainingOwnedCount=$remaining.Count;remaining=$remaining}
$result | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 (Join-Path $taskRoot '../../logs/m5-3g-health.json')
if($listeners.Count -or $remaining.Count){throw 'Final health incomplete'}
Write-Output 'listeners=0 remainingOwned=0'
