param([int]$TimeoutSec=180)
$ErrorActionPreference='Stop'
$work=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$runId='selfcheck-'+(Get-Date -Format 'yyyyMMdd-HHmmss')
$base=Join-Path $work 'artifacts/m6-https'
$root=Join-Path $base $runId
$evidence=Join-Path $work 'artifacts/m6-https-e2e/M0'
New-Item -ItemType Directory -Force $evidence|Out-Null
$before=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
$result=@{version=1;runId=$runId;before16868=$before;passed=$false}
$started=$false
try{
 & (Join-Path $PSScriptRoot 'start-https.ps1') -RunId $runId *> (Join-Path $evidence 'start.log')
 if(-not $?){throw 'start-https failed'}
 $started=$true
 $start=Get-Content -Raw -Encoding UTF8 (Join-Path $root 'start.json')|ConvertFrom-Json
 $ports=@([int]$start.ports.daemon,[int]$start.ports.hook,[int]$start.ports.https)
 $afterStart=@($ports|ForEach-Object{Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess})
 if(@($afterStart|Where-Object{$_.LocalPort -eq [int]$start.ports.daemon}).Count -lt 1){throw "Missing daemon listener on $($start.ports.daemon)"}
 $daemonPid=[int]$start.daemonPid
 $result.ports=$ports;$result.daemonPid=$daemonPid;$result.listenersAfterStart=$afterStart
 & (Join-Path $PSScriptRoot 'stop-https.ps1') -Root $root *> (Join-Path $evidence 'stop.log')
 if(-not $?){throw 'stop-https failed'}
 $started=$false
 $afterStop=@($ports|ForEach-Object{Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue})
 if($afterStop.Count -ne 0){throw 'Owned listeners remain after stop'}
 if(Get-Process -Id $daemonPid -ErrorAction SilentlyContinue){throw 'Owned daemon PID remains after stop'}
 $after=@(Get-NetTCPConnection -LocalPort 16868 -State Listen -ErrorAction SilentlyContinue|Select-Object LocalAddress,LocalPort,OwningProcess)
 $beforeKey=($before|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
 $afterKey=($after|ForEach-Object{"$($_.LocalAddress):$($_.OwningProcess)"}|Sort-Object) -join '|'
 if($beforeKey -ne $afterKey){throw 'Real Paseo 16868 listener changed'}
 $result.afterStop=$after;$result.after16868=$after;$result.realPaseoUnchanged=$true;$result.passed=$true
}catch{$result.error=$_.Exception.Message;throw}
finally{
 if($started){try{& (Join-Path $PSScriptRoot 'stop-https.ps1') -Root $root *>> (Join-Path $evidence 'stop.log')}catch{}}
 foreach($name in @('start.json','resources.json','stop.json','run.json','evidence/prepare.json')){if(Test-Path (Join-Path $root $name)){Copy-Item (Join-Path $root $name) (Join-Path $evidence ($name -replace '[\\/]','-')) -Force}}
 [IO.File]::WriteAllText((Join-Path $evidence 'selfcheck.json'),($result|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
}
Write-Output ('M0 selfcheck passed: '+$root)
