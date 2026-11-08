$ErrorActionPreference='Stop'
$listener=Get-NetTCPConnection -LocalPort 6960 -State Listen | Select-Object -First 1
$worker=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
if(-not $worker.CommandLine.Contains('daemon-worker.js')){throw 'Unexpected listener'}
$chain=@($worker);$item=$worker;$owned=$false
for($i=0;$i -lt 8;$i++){$item=Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ParentProcessId)";if(-not $item){break};$chain+=$item;if($item.CommandLine -and $item.CommandLine.Contains((Join-Path $PSScriptRoot '../../paseo-home-r3'))){$owned=$true;break}}
if(-not $owned){throw 'Missing isolated home ancestry'}
$chain | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot '../../logs/m5-2-r3-crash-receipt.json')
foreach($item in @($chain | Sort-Object CreationDate)){$current=Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ProcessId)";if($current -and $current.CreationDate -eq $item.CreationDate){Stop-Process -Id $item.ProcessId -Force}}
for($i=0;$i -lt 40;$i++){if(-not(Get-NetTCPConnection -LocalPort 6960 -State Listen -ErrorAction SilentlyContinue)){Write-Output 'owned daemon crash injected';exit 0};Start-Sleep -Milliseconds 100}
throw 'listener did not exit'
