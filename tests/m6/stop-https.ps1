param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Root)
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https'))
if(-not $root.StartsWith($base+[IO.Path]::DirectorySeparatorChar)){throw 'Unsafe run root'}
$startFile=Join-Path $root 'start.json'
if(-not (Test-Path $startFile)){throw 'Missing start.json'}
$start=Get-Content -Raw -Encoding UTF8 $startFile|ConvertFrom-Json
$resourcesFile=Join-Path $root 'resources.json'
$resources=@()
if(Test-Path $resourcesFile){$parsed=Get-Content -Raw -Encoding UTF8 $resourcesFile|ConvertFrom-Json;$resources=@($parsed)}
function Stamp($process){if(-not $process){return $null};$created=$process.CreationDate;if($created -is [datetime]){return $created.ToUniversalTime().ToString('o')};return [string]$created}
$runFile=Join-Path $root 'run.json'
$official=@{enabled=$true;status='failed';exitCode=$null;reason='RUN_MANIFEST_MISSING';detail=''}
$runReady=$false
if(Test-Path -LiteralPath $runFile){
 try{$runProbe=Get-Content -Raw -Encoding UTF8 $runFile|ConvertFrom-Json;if($null -ne $runProbe){$runReady=$true}else{$official.reason='RUN_MANIFEST_INVALID'}}catch{$official.reason='RUN_MANIFEST_INVALID'}
}
if($runReady){
 $officialLog=Join-Path $root 'logs/official-stop.log';New-Item -ItemType Directory -Force (Join-Path $root 'logs')|Out-Null
 $oldElectron=$env:ELECTRON_RUN_AS_NODE;$oldNodeOptions=$env:NODE_OPTIONS;$oldRootEnv=$env:M6_HTTPS_ROOT
 $env:ELECTRON_RUN_AS_NODE='1';$env:NODE_OPTIONS='';$env:M6_HTTPS_ROOT=$root
 try{
  $officialProcess=Start-Process 'C:\Program Files\Paseo\Paseo.exe' -ArgumentList @('"C:\Program Files\Paseo\resources\app.asar.unpacked\dist\daemon\node-entrypoint-runner.js"','node-script',('"'+((Join-Path $PSScriptRoot 'shutdown-https-daemon.mjs'))+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput $officialLog -RedirectStandardError ($officialLog+'.err')
  try{Wait-Process -Id $officialProcess.Id -Timeout 30 -ErrorAction Stop}catch{try{Stop-Process -Id $officialProcess.Id -Force}catch{};$official.status='timeout';$official.reason='TIMEOUT'}
  if($official.status -ne 'timeout'){
   try{$officialProcess.Refresh();$official.exitCode=$officialProcess.ExitCode}catch{}
   $stdout='';$stderr=''
   if(Test-Path -LiteralPath $officialLog){try{$stdout=Get-Content -Raw -LiteralPath $officialLog}catch{}}
   if(Test-Path -LiteralPath ($officialLog+'.err')){try{$stderr=Get-Content -Raw -LiteralPath ($officialLog+'.err')}catch{}}
   $official.detail=($stdout+"`n"+$stderr).Trim()
   if($official.detail.Length -gt 2000){$official.detail=$official.detail.Substring(0,2000)}
   if($official.detail -match 'SHUTDOWN_TARGET_REJECTED:([A-Za-z0-9_]+)'){$official.status='rejected';$official.reason=$Matches[1]}
   elseif($official.detail -match '"ok"\s*:\s*true' -and ($null -eq $official.exitCode -or $official.exitCode -eq 0)){$official.status='ok';$official.reason=''}
   elseif($null -eq $official.exitCode){$official.status='failed';$official.reason='EXIT_CODE_UNKNOWN'}
   elseif($official.exitCode -eq 0){$official.status='failed';$official.reason='OK_MARKER_MISSING'}
   else{$official.status='failed';$official.reason=('EXIT_'+$official.exitCode)}
  }
 }catch{$official.status='failed';$official.reason='HELPER_START_FAILED'}
 finally{$env:ELECTRON_RUN_AS_NODE=$oldElectron;$env:NODE_OPTIONS=$oldNodeOptions;$env:M6_HTTPS_ROOT=$oldRootEnv}
}
if($official.status -eq 'ok' -and $start.daemonPid){
 $daemonPid=[int]$start.daemonPid
 $daemonDeadline=(Get-Date).AddSeconds(15)
 do{
  $daemonAlive=Get-CimInstance Win32_Process -Filter "ProcessId=$daemonPid" -ErrorAction SilentlyContinue
  if(-not $daemonAlive){break}
  Start-Sleep -Milliseconds 200
 }while((Get-Date) -lt $daemonDeadline)
}
function Add-Record($process){
 if(-not $process){return}
 if($process.ProcessId -eq $PID -or $process.Name -in @('powershell.exe','pwsh.exe')){return}
 if(@($script:resources|Where-Object{$_.ProcessId -eq [int]$process.ProcessId}).Count -gt 0){return}
 $script:resources+=,[pscustomobject]@{ProcessId=[int]$process.ProcessId;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine}
}
$all=Get-CimInstance Win32_Process
$byPid=@{};foreach($process in $all){$byPid[[int]$process.ProcessId]=$process}
$trusted=@{};$checked=@()
foreach($record in $resources){
 $actual=$byPid[[int]$record.ProcessId]
 if(-not $actual){$checked+=[pscustomobject]@{ProcessId=$record.ProcessId;state='exited';killed=$false};continue}
 if((Stamp $actual) -ne $record.CreationDate -or [string]$actual.CommandLine -ne $record.CommandLine){$checked+=[pscustomobject]@{ProcessId=$record.ProcessId;state='identity-changed';killed=$false};continue}
 $trusted[[int]$record.ProcessId]=[pscustomobject]@{record=$record;creation=$record.CreationDate}
}
$expanded=@{};$queue=@($trusted.Keys)
while($queue.Count -gt 0){
 $parentPid=[int]$queue[0];if($queue.Count -eq 1){$queue=@()}else{$queue=@($queue[1..($queue.Count-1)])}
 $parent=$trusted[$parentPid];if(-not $parent){$parent=$expanded[$parentPid]};if(-not $parent){continue}
 foreach($process in $all){
  $childPid=[int]$process.ProcessId
  if([int]$process.ParentProcessId -ne $parentPid -or $trusted.ContainsKey($childPid) -or $expanded.ContainsKey($childPid)){continue}
  $childCreation=Stamp $process
  if([datetime]$childCreation -lt [datetime]$parent.creation){continue}
  $expanded[$childPid]=[pscustomobject]@{record=$process;creation=$childCreation};Add-Record $process;$queue+=,$childPid
 }
}
$killPids=@($trusted.Keys)+@($expanded.Keys)
$killRecords=@($resources|Where-Object{$killPids -contains [int]$_.ProcessId})
$candidates=@($all|Where-Object{$_.CommandLine -and $_.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and $killPids -notcontains [int]$_.ProcessId}|ForEach-Object{[pscustomobject]@{ProcessId=$_.ProcessId;Name=$_.Name;reason='command-line-only'}})
$before16868=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$checked=@($checked)+@($killRecords|ForEach-Object{[pscustomobject]@{ProcessId=$_.ProcessId;state='owned';killed=$true}})
$sorted=@($killRecords|Sort-Object ProcessId -Descending)
foreach($record in $sorted){
 $actual=$null;try{$actual=Get-CimInstance Win32_Process -Filter "ProcessId=$($record.ProcessId)"}catch{}
 if(-not $actual){continue}
 if((Stamp $actual) -ne $record.CreationDate -or [string]$actual.CommandLine -ne $record.CommandLine){continue}
 Stop-Process -Id $record.ProcessId -Force -ErrorAction SilentlyContinue
}
$deadline=(Get-Date).AddSeconds(30)
do{
 $alive=@($killRecords|Where-Object{$actual=Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId)" -ErrorAction SilentlyContinue;if(-not $actual){return $false};(Stamp $actual) -eq $_.CreationDate -and [string]$actual.CommandLine -eq $_.CommandLine})
 if($alive.Count -eq 0){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $deadline)
if($alive.Count -ne 0){throw "Owned processes remain: $($alive.ProcessId -join ',')"}
$coordinatorLock=Join-Path $root 'registry\coordinator.lock'
if(Test-Path -LiteralPath $coordinatorLock){try{$lock=Get-Content -Raw -Encoding UTF8 $coordinatorLock|ConvertFrom-Json;if($lock.token){[IO.File]::WriteAllText((Join-Path $root 'registry\stop-request.json'),('{"token":"'+$lock.token+'"}'),[Text.UTF8Encoding]::new($false));$lockDeadline=(Get-Date).AddSeconds(10);do{if(-not (Get-CimInstance Win32_Process -Filter "ProcessId=$($lock.pid)" -ErrorAction SilentlyContinue)){break};Start-Sleep -Milliseconds 200}while((Get-Date) -lt $lockDeadline)}}catch{}}
$ports=@([int]$start.ports.daemon,[int]$start.ports.hook,[int]$start.ports.https)
$portDeadline=(Get-Date).AddSeconds(20)
do{
 $remaining=@($ports|Where-Object{Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue})
 if($remaining.Count -eq 0){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $portDeadline)
$after16868=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$beforeKey=($before16868|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
$afterKey=($after16868|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
if($beforeKey -ne $afterKey){throw 'Real Paseo 16868 listener identity changed'}
$residuals=@(Get-CimInstance Win32_Process|Where-Object{$_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0}|ForEach-Object{[pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;Name=$_.Name;CreationDate=(Stamp $_);CommandLine=[string]$_.CommandLine;Path=[string]$_.ExecutablePath}})
$result=@{version=1;root=$root;stoppedAt=(Get-Date).ToUniversalTime().ToString('o');officialShutdown=$official;ports=$ports;processes=$checked;untrustedCandidates=$candidates;residuals=$residuals;realPaseoBefore=$before16868;realPaseoAfter=$after16868;realPaseoUnchanged=$true}
[IO.File]::WriteAllText((Join-Path $root 'stop.json'),($result|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
if($remaining.Count -ne 0){throw "Owned listeners remain: $($remaining -join ',')"}
if($residuals.Count -ne 0){throw "Residual run processes remain: $($residuals.ProcessId -join ',')"}
if($official.enabled -and $official.status -ne 'ok'){throw "Official shutdown not ok: $($official.status) $($official.reason)"}
Write-Output ('Stopped '+$root+' processes='+$checked.Count+' residual=0')
