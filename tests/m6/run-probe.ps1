$ErrorActionPreference='Stop'
$run=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6'))
$env:ELECTRON_RUN_AS_NODE='1'
$arguments=@('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script',('"'+(Join-Path $PSScriptRoot 'probe.mjs')+'"'))
$probe=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput (Join-Path $run 'probe.stdout.log') -RedirectStandardError (Join-Path $run 'probe.stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $run 'probe-process.json')
$probe.ExitCode | Set-Content (Join-Path $run 'probe-exit.txt')
Get-Content (Join-Path $run 'probe.stdout.log')
Get-Content (Join-Path $run 'probe.stderr.log')
exit $probe.ExitCode
