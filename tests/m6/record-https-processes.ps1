param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][int]$DaemonPid)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Root)
$file=Join-Path $root 'resources.json'
$startFile=Join-Path $root 'start.json'
$allowed=@('Paseo.exe','node.exe','conhost.exe','esbuild.exe','cmd.exe')
function Stamp($process){if(-not $process){return $null};$created=$process.CreationDate;if($created -is [datetime]){return $created.ToUniversalTime().ToString('o')};return [string]$created}
while($true){
 $all=@(Get-CimInstance Win32_Process)
 if(-not (Test-Path -LiteralPath $startFile)){Start-Sleep -Milliseconds 100;continue}
 $start=$null;try{$start=Get-Content -Raw -Encoding UTF8 $startFile|ConvertFrom-Json}catch{Start-Sleep -Milliseconds 100;continue}
 if(-not $start -or [int]$start.daemonPid -ne $DaemonPid){break}
 $daemon=@($all|Where-Object ProcessId -eq $DaemonPid)|Select-Object -First 1
 if(-not $daemon){break}
 $expectedCreation=[string]$start.daemonCreationDate
 $expectedCommand=[string]$start.daemonCommandLine
 if(-not $expectedCreation -or -not $expectedCommand){
  $rowsForIdentity=@();if(Test-Path $file){try{$parsedIdentity=Get-Content -Raw -Encoding UTF8 $file|ConvertFrom-Json;$rowsForIdentity=@($parsedIdentity)}catch{}}
  $daemonRecord=@($rowsForIdentity|Where-Object ProcessId -eq $DaemonPid)|Select-Object -First 1
  if($daemonRecord){$expectedCreation=[string]$daemonRecord.CreationDate;$expectedCommand=[string]$daemonRecord.CommandLine}
 }
 if($expectedCreation -and (Stamp $daemon) -ne $expectedCreation){break}
 if($expectedCommand -and [string]$daemon.CommandLine -ne $expectedCommand){break}
 $parents=@{};$parents[$DaemonPid]=[pscustomobject]@{process=$daemon;creation=(Stamp $daemon)}
 $expanded=@{};$queue=@($DaemonPid)
 while($queue.Count -gt 0){
  $parentPid=[int]$queue[0];if($queue.Count -eq 1){$queue=@()}else{$queue=@($queue[1..($queue.Count-1)])}
  $parent=$parents[$parentPid];if(-not $parent){continue}
  foreach($process in $all){
   $childPid=[int]$process.ProcessId
   if([int]$process.ParentProcessId -ne $parentPid -or $parents.ContainsKey($childPid)){continue}
   $childCreation=Stamp $process
   if([datetime]$childCreation -lt [datetime]$parent.creation){continue}
   if($process.Name -notin $allowed){continue}
   $parents[$childPid]=[pscustomobject]@{process=$process;creation=$childCreation}
   $expanded[$childPid]=$process
   $queue+=,$childPid
  }
 }
 $rows=@();if(Test-Path $file){try{$parsed=Get-Content -Raw -Encoding UTF8 $file|ConvertFrom-Json;$rows=@($parsed)}catch{$rows=@()}}
 $known=@{};foreach($row in $rows){$known[[int]$row.ProcessId]=$true}
 $added=$false
 foreach($childPid in $expanded.Keys){
  if($known.ContainsKey([int]$childPid)){continue}
  $process=$expanded[$childPid]
  $rows+=,[pscustomobject]@{ProcessId=[int]$childPid;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine}
  $known[[int]$childPid]=$true;$added=$true
 }
 $homePattern='(?:^|\s)--paseo-home\s+"?'+[regex]::Escape($root)+'(?:\\|"|\s|$)'
 foreach($process in $all){
  $pidValue=[int]$process.ProcessId
  if($known.ContainsKey($pidValue) -or $process.Name -ne 'Paseo.exe'){continue}
  if(-not $process.CommandLine -or $process.CommandLine -notmatch '--paseo-terminal-worker'){continue}
  if($process.CommandLine -notmatch $homePattern){continue}
  $rows+=,[pscustomobject]@{ProcessId=$pidValue;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine}
  $known[$pidValue]=$true;$added=$true
 }
 if($added){$temp=$file+'.'+[guid]::NewGuid().ToString('N')+'.tmp';[IO.File]::WriteAllText($temp,(@($rows)|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false));Move-Item -LiteralPath $temp -Destination $file -Force}
 Start-Sleep -Milliseconds 100
}
