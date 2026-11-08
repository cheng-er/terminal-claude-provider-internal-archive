$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$registry=Join-Path $root 'fixture/registry'
if(Test-Path (Join-Path $registry 'coordinator.lock')){$lease=Get-Content (Join-Path $registry 'coordinator.lock') -Encoding UTF8 -Raw|ConvertFrom-Json
[IO.File]::WriteAllText((Join-Path $registry 'stop-request.json'),(@{token=$lease.token}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))}
for($i=0;$i -lt 100;$i++){
 if(-not (Test-Path (Join-Path $registry 'coordinator.lock'))){Start-Sleep -Milliseconds 250;if(-not (Test-Path (Join-Path $registry 'coordinator.lock'))){break}}
 # SessionStart contenders can acquire the released lease during shutdown.
 if(Test-Path (Join-Path $registry 'coordinator.lock')){$lease=Get-Content (Join-Path $registry 'coordinator.lock') -Encoding UTF8 -Raw|ConvertFrom-Json
 [IO.File]::WriteAllText((Join-Path $registry 'stop-request.json'),(@{token=$lease.token}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))}
 Start-Sleep -Milliseconds 100
}
if(Test-Path (Join-Path $registry 'coordinator.lock')){throw 'Owned coordinator did not stop'}
$receipts=Get-Content (Join-Path $root 'logs/processes.ndjson') -Encoding UTF8|ForEach-Object{$_|ConvertFrom-Json}
foreach($receipt in $receipts){if($receipt.CommandLine -like '*tests*r2-hook-web.mjs*' -or $receipt.CommandLine -like '*tests*web-server.mjs*'){$p=Get-CimInstance Win32_Process -Filter "ProcessId=$($receipt.ProcessId)";if($p -and $p.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fff') -eq $receipt.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fff')){Stop-Process -Id $p.ProcessId -Force}}}
if(Get-NetTCPConnection -LocalPort 18460 -State Listen -ErrorAction SilentlyContinue){throw '18460 still occupied'}
[IO.File]::WriteAllText((Join-Path $registry 'terminal-chat-runtime.json'),'{}',[Text.UTF8Encoding]::new($false))
$c=Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList @(('"'+(Join-Path $root '../../stage/terminal-chat/coordinator.mjs')+'"'),'--registry',('"'+$registry+'"'),'--url','ws://127.0.0.1:6960/ws') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/hooks-coordinator.stdout.log') -RedirectStandardError (Join-Path $root 'logs/hooks-coordinator.stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($c.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress | Add-Content (Join-Path $root 'logs/processes.ndjson') -Encoding UTF8
$w=Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList @(('"'+(Join-Path $root 'r2-hook-web.mjs')+'"'),'--directory',('"'+$registry+'"'),'--port','18460','--static-root','"C:/Program Files/Paseo/resources/app-dist"') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/r2-hook-web.stdout.log') -RedirectStandardError (Join-Path $root 'logs/r2-hook-web.stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($w.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress | Add-Content (Join-Path $root 'logs/processes.ndjson') -Encoding UTF8
Write-Output "hookCoordinator=$($c.Id) hookWeb=$($w.Id) port=18460"
