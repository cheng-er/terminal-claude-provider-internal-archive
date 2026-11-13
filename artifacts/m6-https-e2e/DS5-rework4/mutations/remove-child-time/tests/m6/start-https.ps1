param([switch]$WrongCa,[switch]$OccupyHttpsPort,[switch]$LauncherGate,[int]$DaemonPort=0,[int]$HookPort=0,[int]$HttpsPort=0,[string]$RunId='',[string]$ClaudePath=$env:M6_REAL_CLAUDE_PATH)
$ErrorActionPreference='Stop'
$work=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$base=[IO.Path]::GetFullPath((Join-Path $work 'artifacts/m6-https'))
$banned=@(16868,18468,19660,19468,19662)
function Get-FreePort {
 for($i=0;$i -lt 100;$i++){
  $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
  $listener.Start();$port=([Net.IPEndPoint]$listener.LocalEndpoint).Port;$listener.Stop()
  if($port -gt 1024 -and $banned -notcontains $port){return $port}
 }
 throw 'No safe free port'
}
if($DaemonPort -eq 0){$DaemonPort=Get-FreePort}
if($HookPort -eq 0){do{$HookPort=Get-FreePort}while($HookPort -eq $DaemonPort)}
if($HttpsPort -eq 0){do{$HttpsPort=Get-FreePort}while($HttpsPort -eq $DaemonPort -or $HttpsPort -eq $HookPort)}
foreach($port in @($DaemonPort,$HookPort,$HttpsPort)){if($banned -contains $port){throw "Banned port $port"}}
$uniquePorts=@(@($DaemonPort,$HookPort,$HttpsPort)|Select-Object -Unique)
if($uniquePorts.Count -ne 3){throw 'Duplicate ports'}
if(-not $RunId){$RunId=(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+([guid]::NewGuid().ToString('N').Substring(0,6))}
$root=[IO.Path]::GetFullPath((Join-Path $base $RunId))
if(-not $root.StartsWith($base+[IO.Path]::DirectorySeparatorChar)){throw 'Unsafe run root'}
if(Test-Path $root){throw "Run root already exists: $root"}
foreach($dir in @($root,(Join-Path $root 'home'),(Join-Path $root 'registry'),(Join-Path $root 'fake'),(Join-Path $root 'logs'),(Join-Path $root 'evidence'))){New-Item -ItemType Directory -Force $dir|Out-Null}
. (Join-Path $PSScriptRoot 'https-process-identity.ps1')
$resources=New-Object System.Collections.Generic.List[object]
$recordNames=@('Paseo.exe','node.exe','conhost.exe','esbuild.exe','cmd.exe')
function Add-ProcessRecord($process){
 if(-not $process){return}
 $pidValue=[int]$process.ProcessId
 if(@($resources|Where-Object{$_.ProcessId -eq $pidValue}).Count -gt 0){return}
 $created=$process.CreationDate
 if($created -is [datetime]){$created=$created.ToUniversalTime().ToString('o')}else{$created=[string]$created}
 $resources.Add([pscustomobject]@{ProcessId=$pidValue;ParentProcessId=[int]$process.ParentProcessId;CreationDate=$created;CommandLine=[string]$process.CommandLine})
}
function Save-JsonAtomic([string]$Path,$Value,[int]$Depth){
 $json=$null
 if($null -eq $Value){$json='null'}
 elseif($Value -is [array] -and $Value.Count -eq 0){$json='[]'}
 else{$json=ConvertTo-Json -InputObject $Value -Depth $Depth}
 $temp=$Path+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
 [IO.File]::WriteAllText($temp,$json,[Text.UTF8Encoding]::new($false))
 Move-Item -LiteralPath $temp -Destination $Path -Force
}
function Record-Tree([string]$StartFile){
 $all=@(Get-CimInstance Win32_Process)
 $tree=Get-M6VerifiedProcessTree -StartFile $StartFile -Processes $all -AllowedNames $recordNames
 if(-not $tree.ok){throw $tree.reason}
 foreach($process in $tree.members){Add-ProcessRecord $process}
}
function Save-Resources {
 $array=$resources.ToArray()
 Save-JsonAtomic (Join-Path $root 'resources.json') $array 6
}
$holder=$null;$daemon=$null
try{
 if($OccupyHttpsPort){
  $holder=Start-Process 'C:\Program Files\nodejs\node.exe' -ArgumentList @((Join-Path $PSScriptRoot 'hold-port.mjs'),$HttpsPort) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/holder.stdout.log') -RedirectStandardError (Join-Path $root 'logs/holder.stderr.log')
  $held=$false
  for($i=0;$i -lt 50;$i++){if(Get-NetTCPConnection -LocalPort $HttpsPort -State Listen -ErrorAction SilentlyContinue){$held=$true;break};Start-Sleep -Milliseconds 100}
  if(-not $held){throw 'HTTPS port holder did not listen'}
  $holderInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($holder.Id)";Add-ProcessRecord $holderInfo
 }
 $prepareArgs=@((Join-Path $PSScriptRoot 'prepare-https-runtime.mjs'),'--root',$root,'--daemonPort',$DaemonPort,'--hookPort',$HookPort,'--httpsPort',$HttpsPort)
 if($WrongCa){$prepareArgs+='--wrongCa'}
 & 'C:\Program Files\nodejs\node.exe' @prepareArgs
 if($LASTEXITCODE -ne 0){throw 'prepare-https-runtime failed'}
 $registry=Join-Path $root 'registry';$runtimeFile=Join-Path $registry 'terminal-chat-runtime.json';$daemonUrl='ws://127.0.0.1:'+$DaemonPort+'/ws'
 $providers=@{}
 foreach($id in @('claude','codex','copilot','cursor','opencode','pi','omp','kimi','kiro','trae','mock','mock-slow')){$providers[$id]=@{enabled=$false}}
 foreach($key in @('PASEO_HOME','PASEO_HOST','PASEO_LISTEN','PASEO_AGENT_ID','PASEO_TERMINAL_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL','PASEO_WORKSPACE_ID')){Remove-Item "Env:$key" -ErrorAction SilentlyContinue}
 Remove-Item 'Env:NODE_EXTRA_CA_CERTS' -ErrorAction SilentlyContinue
 $env:M6_HTTPS_ROOT=$root
 $env:M6_HTTPS_DAEMON_PORT=[string]$DaemonPort
 $env:M6_HTTPS_OBSERVER_LOG=(Join-Path $root 'logs/https-requests.ndjson')
 $imports=@(([uri](Join-Path $PSScriptRoot 'isolation-https-preload.mjs')).AbsoluteUri,([uri](Join-Path $PSScriptRoot 'https-listener-observer.mjs')).AbsoluteUri)
 if($LauncherGate){$imports+=([uri](Join-Path $PSScriptRoot 'launcher-verify-gate.mjs')).AbsoluteUri}
 $nodeOptions=(($imports|ForEach-Object{'--import="'+$_+'"'}) -join ' ')
 $env:NODE_OPTIONS=$nodeOptions
 $config=@{
  daemon=@{listen=('127.0.0.1:'+$DaemonPort);relay=@{enabled=$false};usage=@{enabled=$false};mcp=@{enabled=$true;injectIntoAgents=$true}}
  pluginsEnabled=$true
  plugins=@{'terminal-claude-provider'=@{source='directory';path=(Join-Path $work 'stage/terminal-chat/provider');enabled=$true}}
  agents=@{providers=$providers}
  features=@{dictation=@{enabled=$false};voiceMode=@{enabled=$false}}
 }
 $config.agents.providers['terminal-claude']=@{command=@('C:\Program Files\nodejs\node.exe',(Join-Path $work 'stage/terminal-chat/bridge.mjs'));env=@{TERMINAL_CHAT_RUNTIME=$runtimeFile;TERMINAL_CHAT_REGISTRY=$registry;TERMINAL_CHAT_DAEMON_URL=$daemonUrl;TERMINAL_CHAT_LOG_DIR=$registry;TERMINAL_CHAT_PASEO_CONFIG=(Join-Path $root 'home/config.json');NODE_OPTIONS=$nodeOptions}}
 [IO.File]::WriteAllText((Join-Path $root 'home/config.json'),($config|ConvertTo-Json -Depth 30),[Text.UTF8Encoding]::new($false))
 $env:ELECTRON_RUN_AS_NODE='1'
 $env:PASEO_NODE_ENV='production'
 $env:PASEO_RELAY_ENABLED='false'
 $arguments=@('--disable-warning=DEP0040','"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script','"C:\Program Files\Paseo\resources\app.asar\node_modules\@getpaseo\cli\dist\index.js"','daemon','run','--home',('"'+$root+'\home"'))
 $daemon=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/daemon.stdout.log') -RedirectStandardError (Join-Path $root 'logs/daemon.stderr.log')
 $daemonInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($daemon.Id)";Add-ProcessRecord $daemonInfo
 $listening=$false
 for($i=0;$i -lt 120;$i++){
  if(Get-NetTCPConnection -LocalPort $DaemonPort -State Listen -ErrorAction SilentlyContinue){$listening=$true;break}
  $daemon.Refresh();if($daemon.HasExited){throw 'Isolated daemon exited'}
  Start-Sleep -Milliseconds 500
 }
 if(-not $listening){throw 'Isolated daemon startup timed out'}
 $startFile=Join-Path $root 'start.json'
 $daemonCreation=$(if($daemonInfo.CreationDate -is [datetime]){$daemonInfo.CreationDate.ToUniversalTime().ToString('o')}else{[string]$daemonInfo.CreationDate})
 $start=@{version=1;runId=$RunId;root=$root;home=(Join-Path $root 'home');ports=@{daemon=$DaemonPort;hook=$HookPort;https=$HttpsPort};daemonUrl=$daemonUrl;daemonPid=$daemon.Id;daemonCommandLine=[string]$daemonInfo.CommandLine;daemonCreationDate=$daemonCreation;startedAt=(Get-Date).ToUniversalTime().ToString('o');holderPid=if($holder){$holder.Id}else{$null};occupiedHttps=[bool]$OccupyHttpsPort;launcherGate=[bool]$LauncherGate;wrongCa=[bool]$WrongCa;claudeRealPath=$ClaudePath;recorderPid=$null}
 Save-JsonAtomic $startFile $start 8
 Record-Tree -StartFile $startFile
 Save-Resources
 $recorder=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $PSScriptRoot 'record-https-processes.ps1'),'-Root',$root,'-DaemonPid',$daemon.Id) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs/recorder.stdout.log') -RedirectStandardError (Join-Path $root 'logs/recorder.stderr.log')
 $recorderInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($recorder.Id)";Add-ProcessRecord $recorderInfo
 Save-Resources
 $start.recorderPid=$recorder.Id
 Save-JsonAtomic $startFile $start 8
 Write-Output $root
}catch{
 if($daemon){try{$daemon.Refresh();if(-not $daemon.HasExited){Stop-Process -Id $daemon.Id -Force}}catch{}}
 if($holder){try{$holder.Refresh();if(-not $holder.HasExited){Stop-Process -Id $holder.Id -Force}}catch{}}
 Save-Resources
 throw
}
