$ErrorActionPreference='Stop'
$listener=Get-NetTCPConnection -LocalPort 6960 -State Listen
$worker=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
if(-not $worker.CommandLine.Contains('daemon-worker.js')){throw 'Unexpected listener'}
$chain=@($worker);$p=$worker;$owned=$false
for($i=0;$i -lt 8;$i++){$p=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)";if(-not $p){break};$chain+=$p;if($p.CommandLine -and $p.CommandLine.Contains((Join-Path $PSScriptRoot '../../paseo-home-r4'))){$owned=$true;break}}
if(-not $owned){throw 'Listener lacks owned daemon ancestry'}
$chain | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content (Join-Path $PSScriptRoot 'logs/m5-3g-r2-daemon-stop-receipt.json') -Encoding UTF8
$current=Get-CimInstance Win32_Process -Filter "ProcessId=$($worker.ProcessId)"
if(-not $current -or $current.CreationDate -ne $worker.CreationDate){throw 'PID changed'}
node (Join-Path $PSScriptRoot 'cli.mjs') daemon stop
if($LASTEXITCODE -ne 0){node (Join-Path $PSScriptRoot 'cli.mjs') daemon stop --force}
if($LASTEXITCODE -ne 0){throw 'Daemon stop CLI failed'}
for($i=0;$i -lt 30;$i++){if(-not (Get-NetTCPConnection -LocalPort 6960 -State Listen -ErrorAction SilentlyContinue)){exit 0};Start-Sleep -Milliseconds 100}
throw 'Isolated daemon still listening'
