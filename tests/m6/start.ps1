param([switch]$Product,[switch]$Pty,[switch]$Closure,[switch]$NativeMcp,[switch]$LauncherGate)
$ErrorActionPreference='Stop'
$work=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$run=Join-Path $work 'artifacts/m6'
if(Get-NetTCPConnection -LocalPort 19660,19468 -State Listen -ErrorAction SilentlyContinue){throw 'M6 port occupied'}
& 'C:\Program Files\nodejs\node.exe' (Join-Path $PSScriptRoot 'check-runtime-version.mjs')
if($LASTEXITCODE -ne 0){throw 'M6 runtime differs from reviewed vendor; no daemon started'}
New-Item -ItemType Directory -Force (Join-Path $run 'home') | Out-Null
$providers=@{}
foreach($id in @('claude','codex','copilot','cursor','opencode','pi','omp','kimi','kiro','trae','mock','mock-slow')){$providers[$id]=@{enabled=$false}}
$config=@{daemon=@{listen='127.0.0.1:19660';relay=@{enabled=$false};usage=@{enabled=$false}};pluginsEnabled=$true;plugins=@{'m6-terminal-probe'=@{source='directory';path=(Join-Path $PSScriptRoot 'provider');enabled=$true}};agents=@{providers=$providers};features=@{dictation=@{enabled=$false};voiceMode=@{enabled=$false}}}
if($Product -or $Pty){
 $config.plugins=@{'terminal-claude-provider'=@{source='directory';path=(Join-Path $work 'stage/terminal-chat/provider');enabled=$true}}
 $config.agents.providers['terminal-claude']=@{command=@('C:\Program Files\nodejs\node.exe',(Join-Path $PSScriptRoot 'fake-acp.mjs'))}
}
if($Pty){
 $registry=Join-Path $run 'pty-registry'
 New-Item -ItemType Directory -Force $registry | Out-Null
 $runtimeFile=Join-Path $registry 'terminal-chat-runtime.json'
 $runtime=@{managedEnabled=$true;hiddenTerminal=$true;registry=$registry;url='ws://127.0.0.1:19660/ws';hookPort=19468;claudePath='C:\Program Files\nodejs\node.exe';claudeArgs=@((Join-Path $PSScriptRoot 'fake-claude.mjs'));launcherEnv=@{M6_FAKE_ROOT=(Join-Path $run 'pty-fake')};paseoCli=@{program='C:\Program Files\Paseo\Paseo.exe';args=@('C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js','node-script','C:\Program Files\Paseo\resources\app.asar\node_modules\@getpaseo\cli\dist\index.js')}}
 $runtime.paseoCli=Get-Content -Raw -Encoding UTF8 (Join-Path $run 'reviewed-cli.json') | ConvertFrom-Json
 $runtime.launcherEnv.NODE_OPTIONS='' # The synthetic child does not inherit the daemon-only isolation loader.
 if($NativeMcp){$runtime.nativeMcpPrivateRoot=Join-Path $env:LOCALAPPDATA 'Paseo-M6-private-terminal-native-1112';$runtime.nativeMcpExistingServerNames=@()}
 [IO.File]::WriteAllText($runtimeFile,($runtime|ConvertTo-Json -Depth 15),[Text.UTF8Encoding]::new($false))
 $config.agents.providers['terminal-claude']=@{command=@('C:\Program Files\nodejs\node.exe',(Join-Path $work 'stage/terminal-chat/bridge.mjs'));env=@{TERMINAL_CHAT_RUNTIME=$runtimeFile;TERMINAL_CHAT_REGISTRY=$registry;TERMINAL_CHAT_DAEMON_URL='ws://127.0.0.1:19660/ws';TERMINAL_CHAT_LOG_DIR=$registry;TERMINAL_CHAT_PASEO_CONFIG=(Join-Path $run 'home/config.json')}}
}
if($Closure){
 if(-not $Pty){throw 'Closure fixture requires PTY'}
 & 'C:\Program Files\nodejs\node.exe' (Join-Path $PSScriptRoot 'setup-closure-provider.mjs')
 if($LASTEXITCODE -ne 0){throw 'Closure provider preparation failed'}
 $config.plugins['terminal-claude-provider'].path=Join-Path $run 'closure-provider'
 $config.daemon.mcp=@{enabled=$true;injectIntoAgents=$true}
}
if($NativeMcp){if(-not $Pty){throw 'Native MCP fixture requires PTY'};$config.daemon.mcp=@{enabled=$true;injectIntoAgents=$true}}
if($LauncherGate -and -not $NativeMcp){throw 'Launcher gate is a NativeMcp fault fixture only'}
[IO.File]::WriteAllText((Join-Path $run 'home/config.json'),($config|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
foreach($key in @('PASEO_HOME','PASEO_HOST','PASEO_LISTEN','PASEO_AGENT_ID','PASEO_TERMINAL_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL','PASEO_WORKSPACE_ID')){Remove-Item "Env:$key" -ErrorAction SilentlyContinue}
$env:M6_ROOT=$run
$env:NODE_OPTIONS='--import="'+([uri](Join-Path $PSScriptRoot 'isolation-preload.mjs')).AbsoluteUri+'"'
if($LauncherGate){$env:NODE_OPTIONS+=' --import="'+([uri](Join-Path $PSScriptRoot 'launcher-verify-gate.mjs')).AbsoluteUri+'"'}
$env:ELECTRON_RUN_AS_NODE='1'
$env:PASEO_NODE_ENV='production'
$env:PASEO_RELAY_ENABLED='false'
$arguments=@('--disable-warning=DEP0040','"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script','"C:\Program Files\Paseo\resources\app.asar\node_modules\@getpaseo\cli\dist\index.js"','daemon','run','--home',('"'+(Join-Path $run 'home')+'"'))
$daemon=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
Get-CimInstance Win32_Process -Filter "ProcessId=$($daemon.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $run 'resources.json')
for($i=0;$i -lt 40;$i++){
 if(Get-NetTCPConnection -LocalPort 19660 -State Listen -ErrorAction SilentlyContinue){Write-Output "M6 daemon PID $($daemon.Id) listening 19660";exit 0}
 $daemon.Refresh()
 if($daemon.HasExited){throw 'M6 daemon exited'}
 Start-Sleep -Milliseconds 500
}
throw 'M6 daemon startup timed out'
