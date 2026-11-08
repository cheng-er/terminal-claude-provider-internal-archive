param([Parameter(Mandatory=$true)][string]$RunRoot,[Parameter(Mandatory=$true)][int]$RunnerPid)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($RunRoot)){throw 'Absolute run-root required'}
$scope=[IO.Path]::GetFullPath($RunRoot).Replace('\','/').ToLowerInvariant()+'/'
$remaining=@(Get-CimInstance Win32_Process|Where-Object {
 if($_.ProcessId -eq $RunnerPid -or $_.Name -notin @('node.exe','Paseo.exe','msedge.exe') -or -not $_.CommandLine){return $false}
 $_.CommandLine.Replace('\','/').ToLowerInvariant().Contains($scope)
}|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine)
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$result=@{at=[DateTime]::UtcNow.ToString('o');runRoot=$RunRoot;remainingOwnedCount=$remaining.Count;remaining=$remaining;listenerCount=$listeners.Count;listeners=$listeners;operation='read-only process check; no process terminated'}
$result|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $RunRoot 's1t-process-health.json') -Encoding UTF8
if($remaining.Count -or $listeners.Count){throw 'Run process/listener cleanup incomplete'}
Write-Output 'listeners=0 remainingOwned=0'
