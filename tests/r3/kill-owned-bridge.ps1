param([int]$TargetPid,[string]$Receipt)
$ErrorActionPreference='Stop'
$p=Get-CimInstance Win32_Process -Filter "ProcessId=$TargetPid"
$expected=Join-Path $PSScriptRoot '../../stage/terminal-chat/bridge.mjs'
if(-not $p -or -not $p.CommandLine.Replace('\','/').Contains($expected.Replace('\','/'))){throw 'Not the staged bridge'}
$p | Select-Object ProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -LiteralPath $Receipt -Encoding UTF8
$current=Get-CimInstance Win32_Process -Filter "ProcessId=$TargetPid"
if(-not $current -or $current.CreationDate -ne $p.CreationDate){throw 'PID identity changed'}
Stop-Process -Id $TargetPid -Force
