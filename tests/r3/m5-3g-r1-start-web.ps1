$ErrorActionPreference='Stop'
if(Get-NetTCPConnection -LocalPort 18460 -State Listen -ErrorAction SilentlyContinue){throw '18460 occupied'}
$registry=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'sol-registry'))
$w=Start-Process 'C:\Program Files\nodejs\node.exe' -ArgumentList @(('"'+(Join-Path $PSScriptRoot 'r2-hook-web.mjs')+'"'),'--directory',('"'+$registry+'"'),'--clock-file',('"'+(Join-Path $registry 'm5-3-clock.json')+'"'),'--port','18460','--static-root','"C:/Program Files/Paseo/resources/app-dist"') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $PSScriptRoot '../../logs/m5-3g-r1-web.stdout.log') -RedirectStandardError (Join-Path $PSScriptRoot '../../logs/m5-3g-r1-web.stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($w.Id)" | Select-Object ProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot '../../logs/m5-3g-r1-web-process.json')
