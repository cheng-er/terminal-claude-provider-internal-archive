param([switch]$PreserveConfig)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot; $home2=Join-Path $root '../../paseo-home-r4'
if(Get-NetTCPConnection -LocalPort 6960 -State Listen -ErrorAction SilentlyContinue){throw '6960 occupied'}
New-Item -ItemType Directory -Force $home2 | Out-Null
$config=@{daemon=@{listen='127.0.0.1:6960';relay=@{enabled=$false};cors=@{allowedOrigins=@('http://127.0.0.1:18460')}};agents=@{providers=@{'terminal-claude'=@{extends='acp';label='M3 ACP probe';command=@('C:\Program Files\nodejs\node.exe',(Join-Path $root '../../stage/terminal-chat/bridge.mjs'));options=@{supportsMcpServers=$false}}}};features=@{dictation=@{enabled=$false};voiceMode=@{enabled=$false}}}
if(-not $PreserveConfig){[IO.File]::WriteAllText((Join-Path $home2 'config.json'),($config|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))}
$safeConfigPath=[IO.Path]::GetFullPath((Join-Path $home2 'config.json'))
$safeConfig=Get-Content -Raw -Encoding UTF8 $safeConfigPath | ConvertFrom-Json
foreach($provider in @('claude','codex','copilot','cursor','opencode','pi','omp','kimi','kiro','trae','mock','mock-slow')){
 $safeConfig.agents.providers | Add-Member -Force NoteProperty $provider @{enabled=$false}
}
$safeConfig.daemon | Add-Member -Force NoteProperty usage @{enabled=$false}
$safeConfig | Add-Member -Force NoteProperty pluginsEnabled $false
$safeConfig | Add-Member -Force NoteProperty plugins @{}
[IO.File]::WriteAllText($safeConfigPath,($safeConfig|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
$env:M5_ISOLATED_CONFIG=$safeConfigPath
$safetyModule=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../isolation-preload.mjs'))
$safetyModule=([uri]$safetyModule).AbsoluteUri
$env:NODE_OPTIONS='--import="'+$safetyModule+'"'
$daemonLog=Join-Path $home2 'daemon.log'
$priorLines=if(Test-Path $daemonLog){@(Get-Content $daemonLog).Count}else{0}
foreach($k in @('PASEO_HOME','PASEO_HOST','PASEO_LISTEN','PASEO_TERMINAL_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL','PASEO_WORKSPACE_ID')){Remove-Item "Env:$k" -ErrorAction SilentlyContinue}
$env:ELECTRON_RUN_AS_NODE='1';$env:PASEO_NODE_ENV='production';$env:PASEO_RELAY_ENABLED='false'
$nodeArgs=@('--disable-warning=DEP0040')
$nodeArgs+=@('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script','"C:\Program Files\Paseo\resources\app.asar\node_modules\@getpaseo\cli\dist\index.js"','daemon','run','--home',('"'+$home2+'"'))
$d=Start-Process -FilePath 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $nodeArgs -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/daemon.stdout.log') -RedirectStandardError (Join-Path $root 'logs/daemon.stderr.log')
$p=Get-CimInstance Win32_Process -Filter "ProcessId=$($d.Id)"
$p|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine|ConvertTo-Json -Compress|Add-Content (Join-Path $root 'logs/processes.ndjson') -Encoding UTF8
for($i=0;$i -lt 40;$i++){if(Get-NetTCPConnection -LocalPort 6960 -State Listen -ErrorAction SilentlyContinue){break};$d.Refresh();if($d.HasExited){throw 'isolated daemon exited; inspect daemon.stderr.log'};Start-Sleep -Milliseconds 500}
Get-NetTCPConnection -LocalPort 6960 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess

$verified=$false
for($i=0;$i -lt 40;$i++){
 $fresh=@(Get-Content -Encoding UTF8 $daemonLog | Select-Object -Skip $priorLines)
 if($fresh -match '"pluginId":"claude-usage-source"'){throw 'Forbidden plugin loaded'}
 if($fresh -match '"provider":"claude"'){throw 'Builtin Claude provider activity detected'}
 if(($fresh -match 'M5 isolation enforced') -and ($fresh -match 'Server listening on')){$verified=$true;break}
 Start-Sleep -Milliseconds 250
}
if(-not $verified){throw 'No startup isolation proof in daemon log'}
Write-Output 'M5 safety verified: builtin plugins blocked; claude provider disabled; usage off'
