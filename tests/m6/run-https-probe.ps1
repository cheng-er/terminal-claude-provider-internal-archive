param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$Script,[string]$Name='probe',[int]$TimeoutSec=300,[string[]]$Arguments=@(),[string]$ResultFile='',[switch]$RequireProbeExit)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Root)
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https'))
if(-not $root.StartsWith($base+[IO.Path]::DirectorySeparatorChar)){throw 'Unsafe run root'}
if(-not (Test-Path (Join-Path $root 'run.json'))){throw 'Missing run.json'}
$logDir=Join-Path $root 'logs';New-Item -ItemType Directory -Force $logDir|Out-Null
$env:ELECTRON_RUN_AS_NODE='1'
$env:NODE_OPTIONS=''
$env:M6_HTTPS_ROOT=$root
$env:M6_HTTPS_DAEMON_PORT=[string](Get-Content -Raw -Encoding UTF8 (Join-Path $root 'run.json')|ConvertFrom-Json).ports.daemon
$probeExitFile=Join-Path $logDir ($Name+'.probe-exit.txt')
$nonce=[guid]::NewGuid().ToString('N')
$resolvedResult=if($ResultFile){[IO.Path]::GetFullPath($ResultFile)}else{''}
Remove-Item -LiteralPath $probeExitFile -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $logDir ($Name+'.exit.txt')) -ErrorAction SilentlyContinue
if($resolvedResult){Remove-Item -LiteralPath $resolvedResult -ErrorAction SilentlyContinue}
$env:M6_PROBE_EXIT_FILE=$probeExitFile
$env:M6_PROBE_NONCE=$nonce
$env:M6_PROBE_RESULT_FILE=$resolvedResult
$scriptPath=[IO.Path]::GetFullPath($Script)
$argList=@('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script',('"'+$scriptPath+'"'))
foreach($argument in $Arguments){$argList+=$argument}
$probe=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir ($Name+'.stdout.log')) -RedirectStandardError (Join-Path $logDir ($Name+'.stderr.log'))
try{Wait-Process -Id $probe.Id -Timeout $TimeoutSec -ErrorAction Stop}
catch{try{Stop-Process -Id $probe.Id -Force}catch{};throw ('Probe timed out after '+$TimeoutSec+'s: '+$Name)}
$probe.Refresh()
$processExitCode=$null
$rawExit=$probe.ExitCode
if($null -ne $rawExit){
 $integerTypes=@([sbyte],[byte],[int16],[uint16],[int32],[uint32],[int64],[uint64])
 $isInteger=$false
 foreach($integerType in $integerTypes){if($rawExit -is $integerType){$isInteger=$true;break}}
 if($isInteger -and $rawExit -ge [int]::MinValue -and $rawExit -le [int]::MaxValue){$processExitCode=[int]$rawExit}
}
$exitCode=$null
$probeExitValid=$false
if(Test-Path -LiteralPath $probeExitFile){
 $probeExit=(Get-Content -Raw -LiteralPath $probeExitFile).Trim()
 if($probeExit -notmatch '^\d+$'){throw ('Probe exit code invalid: '+$probeExit)}
 $probeExitValue=[bigint]::Parse($probeExit)
 if($probeExitValue -lt [int]::MinValue -or $probeExitValue -gt [int]::MaxValue){throw 'PROBE_EXIT_UNKNOWN'}
 $exitCode=[int]$probeExitValue
 $probeExitValid=$true
}
if(-not $probeExitValid){
 if($null -eq $processExitCode){throw 'PROBE_EXIT_UNKNOWN'}
 $exitCode=$processExitCode
}
if(($resolvedResult -or $RequireProbeExit) -and -not $probeExitValid){throw 'Probe exit code missing'}
if($resolvedResult){
 if(-not (Test-Path -LiteralPath $resolvedResult)){throw ('Probe result missing: '+$ResultFile)}
 try{$resultJson=Get-Content -Raw -Encoding UTF8 $resolvedResult|ConvertFrom-Json}catch{throw ('Probe result invalid: '+$ResultFile)}
 if([string]$resultJson.probeNonce -ne $nonce){throw ('Probe result nonce mismatch: '+$ResultFile)}
}
$probeInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($probe.Id)"
if($probeInfo){$probeInfo|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $logDir ($Name+'.process.json'))}
[IO.File]::WriteAllText((Join-Path $logDir ($Name+'.exit.txt')),[string]$exitCode,[Text.UTF8Encoding]::new($false))
Get-Content (Join-Path $logDir ($Name+'.stdout.log')) -ErrorAction SilentlyContinue
Get-Content (Join-Path $logDir ($Name+'.stderr.log')) -ErrorAction SilentlyContinue
exit $exitCode
