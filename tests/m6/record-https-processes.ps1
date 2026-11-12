param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][int]$DaemonPid)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Root)
$file=Join-Path $root 'resources.json'
function Stamp($process){if(-not $process){return $null};$created=$process.CreationDate;if($created -is [datetime]){return $created.ToUniversalTime().ToString('o')};return [string]$created}
while($true){
 $all=Get-CimInstance Win32_Process
 if(-not @($all|Where-Object ProcessId -eq $DaemonPid)){break}
 $owned=New-Object System.Collections.Generic.HashSet[int];[void]$owned.Add($DaemonPid)
 $changed=$true
 while($changed){$changed=$false;foreach($process in $all){if($owned.Contains([int]$process.ParentProcessId) -and -not $owned.Contains([int]$process.ProcessId)){[void]$owned.Add([int]$process.ProcessId);$changed=$true}}}
 $rows=@();if(Test-Path $file){try{$parsed=Get-Content -Raw -Encoding UTF8 $file|ConvertFrom-Json;$rows=@($parsed)}catch{$rows=@()}}
 $known=@{};foreach($row in $rows){$known[[int]$row.ProcessId]=$true}
 $added=$false
 foreach($process in $all){$pidValue=[int]$process.ProcessId;if(-not $owned.Contains($pidValue) -or $known.ContainsKey($pidValue)){continue};if(-not $process.CommandLine -or $process.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue};$rows+=,[pscustomobject]@{ProcessId=$pidValue;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine};$known[$pidValue]=$true;$added=$true}
 foreach($process in $all){$pidValue=[int]$process.ProcessId;if($known.ContainsKey($pidValue) -or $process.Name -in @('powershell.exe','pwsh.exe')){continue};if(-not $process.CommandLine -or $process.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue};$rows+=,[pscustomobject]@{ProcessId=$pidValue;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine};$known[$pidValue]=$true;$added=$true}
 if($added){$temp=$file+'.'+[guid]::NewGuid().ToString('N')+'.tmp';[IO.File]::WriteAllText($temp,(@($rows)|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false));Move-Item -LiteralPath $temp -Destination $file -Force}
 Start-Sleep -Milliseconds 200
}
