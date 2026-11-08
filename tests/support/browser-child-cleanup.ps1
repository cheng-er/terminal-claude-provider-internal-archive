param([Parameter(Mandatory=$true)][string]$RunRoot)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($RunRoot)
if(-not [IO.Path]::IsPathRooted($RunRoot) -or -not (Test-Path -LiteralPath $root -PathType Container)){throw 'Existing absolute run-root required'}
$edgeStarts=@(Get-ChildItem -LiteralPath $root -Filter 'boundary-*.ndjson' -File|ForEach-Object {Get-Content -LiteralPath $_.FullName -Encoding UTF8|ForEach-Object {if($_){$e=$_|ConvertFrom-Json;if($e.type -eq 'process' -and $e.api -eq 'spawn' -and $e.command -match '[/\\]msedge\.exe$'){$e}}}})
$stopped=@();$refused=@()
foreach($p in @(Get-CimInstance Win32_Process -Filter "Name='SGTool.exe'")){
 $parent=@($edgeStarts|Where-Object {[int]$_.pid -eq $p.ParentProcessId -and $p.CreationDate.ToUniversalTime() -ge ([DateTime]::Parse($_.at).ToUniversalTime().AddSeconds(-1))})
 if(-not $parent.Count){continue}
 $logs=@(Get-ChildItem -LiteralPath $root -Directory -Filter 'work-*'|ForEach-Object {$f=Join-Path $_.FullName ("home/AppData/LocalLow/SogouPY/LOG/APP/SGTool_{0}.log" -f $p.ProcessId);if([IO.File]::Exists($f)){Get-Item -LiteralPath $f}})
 if(-not $logs.Count){$refused+=@{pid=$p.ProcessId;reason='owned Edge parent but no private profile log; not terminated'};continue}
 if(-not @($logs|Where-Object {[Math]::Abs(($_.CreationTimeUtc-$p.CreationDate.ToUniversalTime()).TotalSeconds) -lt 10}).Count){throw 'Private profile log/process creation mismatch'}
 $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
 if(-not $current){continue}
 if($current.CreationDate -ne $p.CreationDate -or $current.CommandLine -ne $p.CommandLine -or $current.ParentProcessId -ne $p.ParentProcessId){throw 'Browser helper ownership changed'}
 $receipt=@{pid=$p.ProcessId;parent=$p.ParentProcessId;creationDate=$p.CreationDate.ToUniversalTime().ToString('o');commandLine=$p.CommandLine;privateLogs=@($logs.FullName);edgeSpawn=$parent;proof='owned Edge parent + private run profile log + creation time + command line'}
 Stop-Process -Id $p.ProcessId
 $until=(Get-Date).AddSeconds(5)
 do{$left=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)";if(-not $left -or $left.CreationDate -ne $p.CreationDate){break};if((Get-Date) -gt $until){throw 'Owned browser helper did not exit'};Start-Sleep -Milliseconds 100}while($true)
 $stopped+=$receipt
}
@{at=[DateTime]::UtcNow.ToString('o');runRoot=$root;stopped=$stopped;refused=$refused}|ConvertTo-Json -Depth 12|Set-Content -LiteralPath (Join-Path $root 's1t-browser-child-cleanup.json') -Encoding UTF8
if($refused.Count){throw 'Unresolved browser helper requires ownership evidence'}
Write-Output "owned browser helpers stopped=$($stopped.Count)"
