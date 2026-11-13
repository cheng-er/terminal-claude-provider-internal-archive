param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][int]$DaemonPid)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Root)
$file=Join-Path $root 'resources.json'
$startFile=Join-Path $root 'start.json'
$allowed=@('Paseo.exe','node.exe','conhost.exe','esbuild.exe','cmd.exe')
. (Join-Path $PSScriptRoot 'https-process-identity.ps1')
while($true){
 $manifest=Read-M6StartManifest -StartFile $startFile
 if(-not $manifest.ok){throw $manifest.reason}
 if([int]$manifest.start.daemonPid -ne $DaemonPid){throw 'ROOT_IDENTITY_MISMATCH'}
 $all=@(Get-CimInstance Win32_Process)
 $tree=Get-M6VerifiedProcessTree -StartFile $startFile -Processes $all -AllowedNames $allowed
 if(-not $tree.ok){throw $tree.reason}
 $rows=@()
 if(Test-Path -LiteralPath $file){
  try{$parsed=Get-Content -Raw -Encoding UTF8 $file|ConvertFrom-Json;$rows=@($parsed)}catch{throw 'RESOURCES_MANIFEST_INVALID'}
 }
 $known=@{};foreach($row in $rows){$known[[int]$row.ProcessId]=$true}
 $added=$false
 foreach($process in $tree.members){
  $pidValue=[int]$process.ProcessId
  if($known.ContainsKey($pidValue)){continue}
  $created=$process.CreationDate
  if($created -is [datetime]){$created=$created.ToUniversalTime().ToString('o')}else{$created=[string]$created}
  $rows+=,[pscustomobject]@{ProcessId=$pidValue;ParentProcessId=[int]$process.ParentProcessId;CreationDate=$created;CommandLine=[string]$process.CommandLine}
  $known[$pidValue]=$true;$added=$true
 }
 if($added){
  $temp=$file+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  [IO.File]::WriteAllText($temp,(ConvertTo-Json -InputObject @($rows) -Depth 6),[Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temp -Destination $file -Force
 }
 Start-Sleep -Milliseconds 100
}
