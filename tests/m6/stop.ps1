$ErrorActionPreference='Stop'
$run=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6'))
$owned=Get-Content -Raw -Encoding UTF8 (Join-Path $run 'resources.json') | ConvertFrom-Json
$process=Get-CimInstance Win32_Process -Filter "ProcessId=$($owned.ProcessId)"
if($process){
 $actual=$process | Select-Object CreationDate | ConvertTo-Json | ConvertFrom-Json
 if($actual.CreationDate -ne $owned.CreationDate -or $process.CommandLine -ne $owned.CommandLine){throw 'Owned PID identity changed'}
 & taskkill /PID $owned.ProcessId /T /F | Out-File -Encoding UTF8 (Join-Path $run 'cleanup.log')
 if($LASTEXITCODE -ne 0){throw 'Owned process cleanup failed'}
}
$registry=Join-Path $run 'pty-registry'
$coordinator=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../stage/terminal-chat/coordinator.mjs'))
$launcher=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../stage/terminal-chat/managed-launcher.mjs'))
$detached=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine.Contains($coordinator) -or $_.CommandLine.Contains($launcher)) -and $_.CommandLine.Contains($registry)})
$detached | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $run 'detached-cleanup.json')
foreach($ownedCoordinator in $detached){
 & taskkill /PID $ownedCoordinator.ProcessId /T /F | Add-Content -Encoding UTF8 (Join-Path $run 'cleanup.log')
 if($LASTEXITCODE -ne 0){throw 'Detached coordinator cleanup failed'}
}
if(Get-NetTCPConnection -LocalPort 19660 -State Listen -ErrorAction SilentlyContinue){throw 'M6 listener remains'}
if(Get-NetTCPConnection -LocalPort 19468 -State Listen -ErrorAction SilentlyContinue){throw 'M6 hook listener remains'}
Write-Output 'M6 owned process tree stopped, no listener on 19660'
