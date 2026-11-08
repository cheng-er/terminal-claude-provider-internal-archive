$ErrorActionPreference='Stop'
$taskM5=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskRuns=[IO.Path]::GetFullPath((Join-Path $taskM5 'artifacts/runs'))
$taskPrefix=($taskRuns.Replace('\','/')+'/m5-3i-').ToLowerInvariant()
$taskDriverPrefix=($taskM5.Replace('\','/')+'/tests/m5-3i-').ToLowerInvariant()
$taskAll=@(Get-CimInstance Win32_Process)
$taskOwned=@($taskAll | Where-Object { $_.Name -in @('node.exe','Paseo.exe','msedge.exe') -and $_.CommandLine -and ($_.CommandLine.Replace('\','/').ToLowerInvariant().Contains($taskPrefix) -or $_.CommandLine.Replace('\','/').ToLowerInvariant().Contains($taskDriverPrefix) -or $_.CommandLine.Replace('\','/').ToLowerInvariant().Contains('m5/tests/m5-3i-')) })
$taskListeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
 @{port=$_.LocalPort;pid=$_.OwningProcess;owned=(@($taskOwned | Where-Object ProcessId -eq $_.OwningProcess).Count -gt 0)}
})
$taskRemainingDirs=@(Get-ChildItem -LiteralPath $taskRuns -Directory | Where-Object Name -like 'm5-3i-*' | ForEach-Object {
 Get-ChildItem -LiteralPath $_.FullName -Directory | Where-Object { $_.Name -like 'work-*' -or (Test-Path -LiteralPath (Join-Path $_.FullName '.s1t-owner.json')) } | Select-Object -ExpandProperty FullName
})
$taskResult=@{at=[DateTime]::UtcNow.ToString('o');remainingOwnedCount=$taskOwned.Count;remainingOwned=@($taskOwned | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine);ownedListenerCount=@($taskListeners | Where-Object owned).Count;listeners=$taskListeners;remainingOwnedDirectories=$taskRemainingDirs;readOnly=$true}
$taskResult | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $taskM5 'logs/m5-3i-final-health.json')
if ($taskOwned.Count -or @($taskListeners | Where-Object owned).Count -or $taskRemainingDirs.Count) { throw 'Task cleanup incomplete' }
Write-Output 'owned processes=0 owned listeners=0 owned temporary directories=0'
