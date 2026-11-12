$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$work=[IO.Path]::GetFullPath((Join-Path $root '../..'))
if(Get-NetTCPConnection -LocalPort 19660,19468 -State Listen -ErrorAction SilentlyContinue){throw 'M6 port occupied before field pair'}
& 'C:/Program Files/nodejs/node.exe' (Join-Path $work 'tests/m6/check-runtime-version.mjs')
if($LASTEXITCODE -ne 0){throw 'Unreviewed field runtime'}
& 'C:/Program Files/nodejs/node.exe' (Join-Path $root 'field-setup.mjs')
if($LASTEXITCODE -ne 0){throw 'Field setup failed'}
$pair=Get-Content -Raw -Encoding UTF8 (Join-Path $root 'field-pair-current.json') | ConvertFrom-Json
foreach($group in $pair.groups){
 foreach($key in @('PASEO_HOME','PASEO_HOST','PASEO_LISTEN','PASEO_AGENT_ID','PASEO_WORKSPACE_ID','PASEO_TERMINAL_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL')){Remove-Item "Env:$key" -ErrorAction SilentlyContinue}
 $env:ELECTRON_RUN_AS_NODE='1';$env:PASEO_NODE_ENV='production';$env:PASEO_RELAY_ENABLED='false';$env:M6_FIELD_HOME=$group.home
 $env:NODE_OPTIONS='--import="'+([uri](Join-Path $root 'field-preload.mjs')).AbsoluteUri+'"'
 $args=@('--disable-warning=DEP0040','"C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js"','node-script','"C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/cli/dist/index.js"','daemon','run','--home',('"'+$group.home+'"'))
 $daemon=Start-Process 'C:/Program Files/Paseo/Paseo.exe' -ArgumentList $args -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $group.arm 'daemon.stdout.log') -RedirectStandardError (Join-Path $group.arm 'daemon.stderr.log')
 $ledger=Get-CimInstance Win32_Process -Filter "ProcessId=$($daemon.Id)" | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine
 $ledger | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $group.arm 'resources.json')
 try{
  $ready=$false;for($i=0;$i -lt 50;$i++){if(Get-NetTCPConnection -LocalPort 19660 -State Listen -ErrorAction SilentlyContinue){$ready=$true;break};$daemon.Refresh();if($daemon.HasExited){throw 'Field daemon exited'};Start-Sleep -Milliseconds 200}
  if(-not $ready){throw 'Field daemon startup deadline'}
  $probe=Start-Process 'C:/Program Files/Paseo/Paseo.exe' -ArgumentList @(('"'+(Join-Path $root 'field-probe.mjs')+'"'),$group.name) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput (Join-Path $group.arm 'probe.stdout.log') -RedirectStandardError (Join-Path $group.arm 'probe.stderr.log')
  $probe.ExitCode | Set-Content (Join-Path $group.arm 'probe-exit.txt')
  if($probe.ExitCode -ne 0){Get-Content -Encoding UTF8 (Join-Path $group.arm 'probe.stderr.log') -Tail 15;throw ('Field arm failed '+$group.name)}
 }finally{
  $actual=Get-CimInstance Win32_Process -Filter "ProcessId=$($ledger.ProcessId)"
  $actualCreated=$actual | Select-Object CreationDate | ConvertTo-Json
  $expectedCreated=$ledger | Select-Object CreationDate | ConvertTo-Json
  if($actual){if($actual.CommandLine -ne $ledger.CommandLine -or $actualCreated -ne $expectedCreated){throw 'Field daemon PID identity changed'};& taskkill /PID $ledger.ProcessId /T /F | Out-File -Encoding UTF8 (Join-Path $group.arm 'cleanup.log');if($LASTEXITCODE -ne 0){throw 'Field cleanup failed'}}
  if(Get-NetTCPConnection -LocalPort 19660 -State Listen -ErrorAction SilentlyContinue){throw 'Field listener remains'}
  & 'C:/Program Files/nodejs/node.exe' -e "require('fs').copyFileSync(process.argv[1],process.argv[2])" $group.file (Join-Path $group.arm 'stopped.json')
 }
}
Write-Output ('Field pair finished '+$pair.work)
