# Shared process-identity helpers for the M6 isolated run.
# A process is only part of the run when PID, CreationDate and CommandLine all
# have values and match the identity saved in start.json. Missing or empty
# fields stop the caller instead of widening the tree by PID alone.

function ConvertTo-M6Stamp {
 param($Value)
 if($null -eq $Value){return ''}
 if($Value -is [datetime]){return $Value.ToUniversalTime().ToString('o')}
 return ([string]$Value).Trim()
}

function Read-M6StartManifest {
 param([string]$StartFile)
 $result=@{ok=$false;reason='START_MANIFEST_INVALID';start=$null}
 if(-not $StartFile){return $result}
 if(-not (Test-Path -LiteralPath $StartFile -PathType Leaf)){return $result}
 try{
  $text=Get-Content -Raw -LiteralPath $StartFile -Encoding UTF8
  if(-not $text){return $result}
  $parsed=$text|ConvertFrom-Json
  if($null -eq $parsed){return $result}
  $result.ok=$true;$result.start=$parsed
 }catch{}
 return $result
}

function Get-M6RootIdentity {
 param($Start)
 if($null -eq $Start){return @{ok=$false;reason='ROOT_IDENTITY_MISSING';identity=$null}}
 $pidValue=0
 try{$pidValue=[int]$Start.daemonPid}catch{return @{ok=$false;reason='ROOT_IDENTITY_MISSING';identity=$null}}
 $creation=ConvertTo-M6Stamp $Start.daemonCreationDate
 $command=[string]$Start.daemonCommandLine
 if($pidValue -le 0 -or -not $creation -or -not $command.Trim()){return @{ok=$false;reason='ROOT_IDENTITY_MISSING';identity=$null}}
 return @{ok=$true;reason='';identity=[pscustomobject]@{ProcessId=$pidValue;CreationDate=$creation;CommandLine=$command}}
}

function Test-M6ProcessIdentity {
 param($Expected,$Actual)
 if($null -eq $Expected -or $null -eq $Actual){return $false}
 try{if([int]$Expected.ProcessId -ne [int]$Actual.ProcessId){return $false}}catch{return $false}
 if((ConvertTo-M6Stamp $Actual.CreationDate) -ne (ConvertTo-M6Stamp $Expected.CreationDate)){return $false}
 if([string]$Actual.CommandLine -ne [string]$Expected.CommandLine){return $false}
 return $true
}

function Get-M6VerifiedProcessTree {
 param([string]$StartFile,[object[]]$Processes,[string[]]$AllowedNames)
 $manifest=Read-M6StartManifest -StartFile $StartFile
 if(-not $manifest.ok){return @{ok=$false;reason=$manifest.reason;members=@()}}
 $rootResult=Get-M6RootIdentity -Start $manifest.start
 if(-not $rootResult.ok){return @{ok=$false;reason=$rootResult.reason;members=@()}}
 $all=@($Processes)
 $rootProcess=$null
 foreach($process in $all){if([int]$process.ProcessId -eq [int]$rootResult.identity.ProcessId){$rootProcess=$process;break}}
 if($null -eq $rootProcess){return @{ok=$false;reason='ROOT_IDENTITY_MISMATCH';members=@()}}
 if(-not (Test-M6ProcessIdentity -Expected $rootResult.identity -Actual $rootProcess)){return @{ok=$false;reason='ROOT_IDENTITY_MISMATCH';members=@()}}
 $members=New-Object System.Collections.Generic.List[object]
 $members.Add($rootProcess)
 $records=@{}
 $records[[int]$rootProcess.ProcessId]=[pscustomobject]@{process=$rootProcess;creation=(ConvertTo-M6Stamp $rootProcess.CreationDate)}
 $expanded=New-Object System.Collections.Generic.HashSet[int]
 [void]$expanded.Add([int]$rootProcess.ProcessId)
 $queue=New-Object System.Collections.Generic.Queue[int]
 $queue.Enqueue([int]$rootProcess.ProcessId)
 while($queue.Count -gt 0){
  $parentPid=$queue.Dequeue()
  $parent=$records[$parentPid]
  if($null -eq $parent){continue}
  foreach($process in $all){
   $childPid=[int]$process.ProcessId
   if([int]$process.ParentProcessId -ne $parentPid){continue}
   if($expanded.Contains($childPid)){continue}
   $childStamp=ConvertTo-M6Stamp $process.CreationDate
   if(-not $childStamp){continue}
   try{if([datetime]$childStamp -lt [datetime]$parent.creation){continue}}catch{continue}
   if($AllowedNames -and ([string]$process.Name -notin $AllowedNames)){continue}
   [void]$expanded.Add($childPid)
   $records[$childPid]=[pscustomobject]@{process=$process;creation=$childStamp}
   $members.Add($process)
   $queue.Enqueue($childPid)
  }
 }
 return @{ok=$true;reason='';members=$members.ToArray()}
}
