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
if(Get-NetTCPConnection -LocalPort 19660 -State Listen -ErrorAction SilentlyContinue){throw 'M6 listener remains'}
Write-Output 'M6 owned process tree stopped, no listener on 19660'
