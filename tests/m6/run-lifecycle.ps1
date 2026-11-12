param([ValidateSet('coordinator','daemon','pending')][string]$Scenario='coordinator',[int]$DeadlineSeconds=120)
$ErrorActionPreference='Stop'
$out=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6/lifecycle-1596'))
$scriptPath=Join-Path $PSScriptRoot ('lifecycle-'+$Scenario+'-probe.mjs')
$env:ELECTRON_RUN_AS_NODE='1'
$env:NODE_OPTIONS=''
$arguments=@('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script',('"'+$scriptPath+'"'))
$probe=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $out ($Scenario+'.stdout.log')) -RedirectStandardError (Join-Path $out ($Scenario+'.stderr.log'))
$null=$probe.Handle # Cache the exit-code handle before the child can finish.
$identity=Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)"
if(-not $identity -or -not $identity.CommandLine.Contains($scriptPath)){throw 'Probe identity not established'}
$record=@{pid=$identity.ProcessId;created=$identity.CreationDate;scenario=$Scenario;deadlineSeconds=$DeadlineSeconds;timedOut=$false}
if(-not $probe.WaitForExit($DeadlineSeconds*1000)){
 $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)"
 if($current.CreationDate -ne $identity.CreationDate -or -not $current.CommandLine.Contains($scriptPath)){throw 'Probe identity changed; no process stopped'}
 $record.timedOut=$true
 Stop-Process -Id $probe.Id
 $probe.WaitForExit()
}
$record.exitCode=$probe.ExitCode
$record | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $out ($Scenario+'-controller.json'))
Get-Content (Join-Path $out ($Scenario+'.stdout.log'))
Get-Content (Join-Path $out ($Scenario+'.stderr.log'))
if($record.timedOut){exit 124}
if($null -eq $probe.ExitCode){throw 'Native probe exit code unavailable'}
exit $probe.ExitCode
