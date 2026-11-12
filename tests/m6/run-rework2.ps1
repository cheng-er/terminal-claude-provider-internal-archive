param([switch]$Model)
$ErrorActionPreference='Stop'
$out=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6/rework2'))
[void][IO.Directory]::CreateDirectory($out)
$prefix=if($Model){'model'}else{'native'}
$scriptPath=Join-Path $PSScriptRoot $(if($Model){'rework2-model-probe.mjs'}else{'rework2-coordinator-probe.mjs'})
$env:ELECTRON_RUN_AS_NODE='1';$env:NODE_OPTIONS=''
$arguments=@('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script',('"'+$scriptPath+'"'))
$probe=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $out ($prefix+'.stdout.log')) -RedirectStandardError (Join-Path $out ($prefix+'.stderr.log'))
$null=$probe.Handle
$identity=Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)"
if(-not $identity.CommandLine.Contains($scriptPath)){throw 'Probe identity not established'}
$record=@{pid=$probe.Id;created=$identity.CreationDate;deadlineSeconds=120;timedOut=$false}
if(-not $probe.WaitForExit(120000)){$current=Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)";if($current.CreationDate -ne $identity.CreationDate -or -not $current.CommandLine.Contains($scriptPath)){throw 'Probe identity changed; no kill'};$record.timedOut=$true;Stop-Process -Id $probe.Id;$probe.WaitForExit()}
$record.exitCode=$probe.ExitCode
$record|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $out ($prefix+'-controller.json'))
Get-Content (Join-Path $out ($prefix+'.stdout.log'));Get-Content (Join-Path $out ($prefix+'.stderr.log'))
if($record.timedOut){exit 124};if($null -eq $probe.ExitCode){throw 'Missing native exit code'};exit $probe.ExitCode
