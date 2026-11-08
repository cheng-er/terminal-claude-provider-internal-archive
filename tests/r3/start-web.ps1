$ErrorActionPreference='Stop'
if(Get-NetTCPConnection -LocalPort 18460 -State Listen -ErrorAction SilentlyContinue){throw '18460 occupied'}
$web=Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList @(('"'+(Join-Path $PSScriptRoot 'web-server.mjs')+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $PSScriptRoot 'logs/web.stdout.log') -RedirectStandardError (Join-Path $PSScriptRoot 'logs/web.stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($web.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress | Add-Content (Join-Path $PSScriptRoot 'logs/processes.ndjson') -Encoding UTF8
