$ErrorActionPreference='Stop'
$receipt=Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot '../../logs/m5-3g-web-process.json')|ConvertFrom-Json
$p=Get-CimInstance Win32_Process -Filter "ProcessId=$($receipt.ProcessId)"
if(-not $p){throw 'Owned web process missing'}
$delta=[Math]::Abs(($p.CreationDate.ToUniversalTime()-([DateTime]$receipt.CreationDate).ToUniversalTime()).TotalMilliseconds)
if($delta -gt 1 -or $p.CommandLine -ne $receipt.CommandLine){throw 'PID / CreationDate / command mismatch'}
$p|Select-Object ProcessId,CreationDate,CommandLine|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot '../../logs/m5-3g-owner-stop-receipt.json')
Stop-Process -Id $p.ProcessId -Force
Write-Output 'Only the verified HTTP holder stopped'
