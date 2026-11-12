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
function Add-Record($process){
 if(-not $process){return}
 if($process.ProcessId -eq $PID -or $process.Name -in @('powershell.exe','pwsh.exe')){return}
 if(@($script:resources|Where-Object{$_.ProcessId -eq [int]$process.ProcessId}).Count -gt 0){return}
 $script:resources+=,[pscustomobject]@{ProcessId=[int]$process.ProcessId;ParentProcessId=[int]$process.ParentProcessId;CreationDate=(Stamp $process);CommandLine=[string]$process.CommandLine}
}
$all=Get-CimInstance Win32_Process
foreach($process in $all){
 if($process.CommandLine -and $process.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0){Add-Record $process}
}
$owned=New-Object System.Collections.Generic.HashSet[int]
foreach($record in $resources){[void]$owned.Add([int]$record.ProcessId)}
$changed=$true
while($changed){$changed=$false;foreach($process in $all){if($owned.Contains([int]$process.ParentProcessId) -and -not $owned.Contains([int]$process.ProcessId)){[void]$owned.Add([int]$process.ProcessId);Add-Record $process;$changed=$true}}}
$before16868=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$checked=@()
foreach($record in $resources){
 $actual=$null
 try{$actual=Get-CimInstance Win32_Process -Filter "ProcessId=$($record.ProcessId)"}catch{}
 if(-not $actual){$checked+=[pscustomobject]@{ProcessId=$record.ProcessId;state='exited';killed=$false};continue}
 if((Stamp $actual) -ne $record.CreationDate -or [string]$actual.CommandLine -ne $record.CommandLine){$checked+=[pscustomobject]@{ProcessId=$record.ProcessId;state='identity-changed';killed=$false};continue}
 $checked+=[pscustomobject]@{ProcessId=$record.ProcessId;state='owned';killed=$true}
}
$sorted=@($resources|Sort-Object ProcessId -Descending)
foreach($record in $sorted){
 $actual=$null;try{$actual=Get-CimInstance Win32_Process -Filter "ProcessId=$($record.ProcessId)"}catch{}
 if(-not $actual){continue}
 if((Stamp $actual) -ne $record.CreationDate -or [string]$actual.CommandLine -ne $record.CommandLine){continue}
 Stop-Process -Id $record.ProcessId -Force -ErrorAction SilentlyContinue
}
$deadline=(Get-Date).AddSeconds(30)
do{
 $alive=@($resources|Where-Object{Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId)" -ErrorAction SilentlyContinue})
 if($alive.Count -eq 0){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $deadline)
if($alive.Count -ne 0){throw "Owned processes remain: $($alive.ProcessId -join ',')"}
$ports=@([int]$start.ports.daemon,[int]$start.ports.hook,[int]$start.ports.https)
$portDeadline=(Get-Date).AddSeconds(20)
do{
 $remaining=@($ports|Where-Object{Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue})
 if($remaining.Count -eq 0){break}
 Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $portDeadline)
if($remaining.Count -ne 0){throw "Owned listeners remain: $($remaining -join ',')"}
$after16868=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$beforeKey=($before16868|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
$afterKey=($after16868|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
if($beforeKey -ne $afterKey){throw 'Real Paseo 16868 listener identity changed'}
$result=@{version=1;root=$root;stoppedAt=(Get-Date).ToUniversalTime().ToString('o');ports=$ports;processes=$checked;realPaseoBefore=$before16868;realPaseoAfter=$after16868;realPaseoUnchanged=$true}
[IO.File]::WriteAllText((Join-Path $root 'stop.json'),($result|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
Write-Output ('Stopped '+$root+' processes='+$checked.Count)
