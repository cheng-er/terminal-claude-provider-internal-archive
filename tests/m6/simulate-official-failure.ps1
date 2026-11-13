$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https-e2e/DS5-rework4b/negative/official-failure'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$runBase=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https/rework4-official-failure'))
[IO.Directory]::CreateDirectory($runBase)|Out-Null
$stop=Join-Path $PSScriptRoot 'stop-https.ps1'
$created=[datetime]::UtcNow.AddMinutes(-5).ToUniversalTime().ToString('o')
function Invoke-Case([string]$name,[string]$mode,[string]$expectedStatus,[string]$expectedReason,[bool]$expectOk){
 $root=Join-Path $runBase $name
 [IO.Directory]::CreateDirectory($root)|Out-Null
 @{version=1;root=$root;home=(Join-Path $root 'home');ports=@{daemon=33001;hook=33002;https=33003};daemonUrl='ws://127.0.0.1:33001/ws'}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 (Join-Path $root 'start.json')
 if($mode -eq 'run-missing'){Remove-Item -LiteralPath (Join-Path $root 'run.json') -Force -ErrorAction SilentlyContinue}else{'{}'|Set-Content -Encoding UTF8 (Join-Path $root 'run.json')}
 $record=[pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$created;CommandLine='owned-daemon'}
 [IO.File]::WriteAllText((Join-Path $root 'resources.json'),('['+(ConvertTo-Json -InputObject $record -Compress)+']'),[Text.UTF8Encoding]::new($false))
 $stopPath=($stop -replace "'","''")
 $rootPath=($root -replace "'","''")
 $resultFile=($root -replace "'","''")+'\wrapper-result.json'
 $wrapper=Join-Path $root 'wrapper.ps1'
 $wrapperText=@"
`$ErrorActionPreference='Stop'
`$global:simMode='$mode'
`$global:simRows=@([pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate='$created';CommandLine='owned-daemon';Name='Paseo.exe'})
`$global:simKilled=@()
function Start-Process { param(`$FilePath,`$ArgumentList,`$WindowStyle,[switch]`$PassThru,`$RedirectStandardOutput,`$RedirectStandardError)
 [IO.File]::WriteAllText(`$RedirectStandardOutput,'')
 if(`$global:simMode -eq 'ok'){[IO.File]::WriteAllText(`$RedirectStandardOutput,'{"ok":true}')}
 elseif(`$global:simMode -eq 'failed'){[IO.File]::WriteAllText(`$RedirectStandardError,'mock official shutdown failed')}
 elseif(`$global:simMode -eq 'rejected'){[IO.File]::WriteAllText(`$RedirectStandardError,'SHUTDOWN_TARGET_REJECTED:HOME_MISMATCH')}
 else{[IO.File]::WriteAllText(`$RedirectStandardError,'')}
 `$p=[pscustomobject]@{Id=888888;ExitCode=`$(if(`$global:simMode -eq 'ok'){0}elseif(`$global:simMode -eq 'rejected'){2}else{1})}
 `$p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 `$p
}
function Wait-Process { param(`$Id,`$Timeout,`$ErrorAction) if(`$global:simMode -eq 'timeout'){throw 'simulated timeout'} }
function Get-CimInstance { param(`$ClassName,`$Filter,`$ErrorAction)
 if(`$Filter){`$id=[int]([regex]::Match(`$Filter,'\d+').Value);return @(`$global:simRows|Where-Object ProcessId -eq `$id)}
 return @(`$global:simRows)
}
function Stop-Process { param(`$Id,[switch]`$Force,`$ErrorAction) `$global:simKilled+=[int]`$Id;`$global:simRows=@(`$global:simRows|Where-Object{`$_.ProcessId -ne [int]`$Id}) }
function Get-NetTCPConnection { param(`$LocalPort,`$State,`$ErrorAction) return @() }
`$errorText=`$null
try{& '$stopPath' -Root '$rootPath'}catch{`$errorText=`$_.Exception.Message}
@{killed=@(`$global:simKilled);error=`$errorText}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 '$resultFile'
if(`$errorText){exit 1}
"@
 [IO.File]::WriteAllText($wrapper,$wrapperText,[Text.UTF8Encoding]::new($true))
 $log=Join-Path $base ($name+'.log')
 $process=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',$wrapper) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $log -RedirectStandardError ($log+'.err')
 $exitCode=[int]$process.ExitCode
 $stopJson=$null;try{$stopJson=Get-Content -Raw -Encoding UTF8 (Join-Path $root 'stop.json')|ConvertFrom-Json}catch{}
 $wrapperResult=$null;try{$wrapperResult=Get-Content -Raw -Encoding UTF8 $resultFile|ConvertFrom-Json}catch{}
 $status=[string]$stopJson.officialShutdown.status
 $reason=[string]$stopJson.officialShutdown.reason
 $killed=@($wrapperResult.killed|ForEach-Object{[int]$_})
 $passed=if($expectOk){($exitCode -eq 0) -and ($status -eq $expectedStatus) -and ($killed -contains 300001)}else{($exitCode -ne 0) -and ($status -eq $expectedStatus) -and ($reason -match [regex]::Escape($expectedReason)) -and ($killed -contains 300001)}
 [pscustomobject]@{name=$name;passed=$passed;exitCode=$exitCode;status=$status;reason=$reason;expectedStatus=$expectedStatus;expectedReason=$expectedReason;killed=$killed;error=$wrapperResult.error}
}
$cases=@()
$cases+=Invoke-Case 'failed' 'failed' 'failed' 'EXIT_1' $false
$cases+=Invoke-Case 'timeout' 'timeout' 'timeout' 'TIMEOUT' $false
$cases+=Invoke-Case 'rejected' 'rejected' 'rejected' 'HOME_MISMATCH' $false
$cases+=Invoke-Case 'run-missing' 'run-missing' 'failed' 'RUN_MANIFEST_MISSING' $false
$cases+=Invoke-Case 'ok' 'ok' 'ok' '' $true
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 7|Set-Content -Encoding UTF8 (Join-Path $base 'result.json')
$cases|Format-Table -AutoSize|Out-String -Width 220
if(-not $passed){exit 1}
