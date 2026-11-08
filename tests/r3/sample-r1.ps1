param([string]$Phase,[string]$Targets,[int]$Count=24)
$ErrorActionPreference='Stop'
$spec=Get-Content -LiteralPath $Targets -Raw -Encoding UTF8 | ConvertFrom-Json
$clock=[Diagnostics.Stopwatch]::StartNew();$previous=@{};$records=@()
for($i=0;$i -le $Count;$i++){
 if($i -gt 0){Start-Sleep -Seconds 5}
 $filter=($spec | ForEach-Object {"ProcessId=$([int]$_.pid)"}) -join ' OR '
 $snapshot=@(Get-CimInstance Win32_Process -Filter $filter)
 foreach($t in $spec){$p=$snapshot | Where-Object ProcessId -eq $t.pid;if(-not $p -or -not $p.CommandLine.Replace('\','/').Contains($PSScriptRoot.Replace('\','/')+'/../../stage/terminal-chat/')){throw 'Target lost or outside staged code'}
 $stamp=$p.CreationDate.ToUniversalTime().ToString('o');$cpu=[double]$p.KernelModeTime+[double]$p.UserModeTime;$now=$clock.Elapsed.TotalSeconds
 if($previous.ContainsKey($t.pid)){if($previous[$t.pid].stamp -ne $stamp){throw 'PID reused'};$elapsed=$now-$previous[$t.pid].time;$records+=@{label=$t.label;pid=$t.pid;creation=$stamp;at=[DateTime]::UtcNow.ToString('o');elapsedSeconds=$elapsed;cpuPercent=($cpu-$previous[$t.pid].cpu)/10000000/$elapsed*100;privateMiB=[double]$p.PrivatePageCount/1048576;workingSetMiB=[double]$p.WorkingSetSize/1048576}}
 $previous[$t.pid]=@{stamp=$stamp;time=$now;cpu=$cpu}
 }
}
$result=@{phase=$Phase;count=$Count;actualSeconds=$clock.Elapsed.TotalSeconds;formula='delta(kernel+user 100ns)/1e7/actual elapsed seconds*100, single-core';samples=$records}
$result | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $PSScriptRoot "logs/r1-resource-$Phase.json") -Encoding UTF8
Write-Output "$Phase samples=$Count seconds=$($clock.Elapsed.TotalSeconds)"
