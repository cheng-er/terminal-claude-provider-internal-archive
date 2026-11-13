$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https-e2e/DS5-rework4b/negative/listener-chain'))
[IO.Directory]::CreateDirectory($base)|Out-Null
. (Join-Path $PSScriptRoot 'https-process-identity.ps1')
function New-Row([int]$id,[int]$parent,[string]$created,[string]$command,[string]$name='Paseo.exe'){
 [pscustomobject]@{ProcessId=$id;ParentProcessId=$parent;CreationDate=$created;CommandLine=$command;Name=$name}
}
function Invoke-Case([string]$name,[object[]]$rows,[int]$listener,[string]$expectedReason,[int]$expectedChain=0){
 $root=Join-Path $base $name;[IO.Directory]::CreateDirectory($root)|Out-Null
 $startFile=Join-Path $root 'start.json'
 $start=@{daemonPid=300001;daemonCreationDate=$script:t0;daemonCommandLine='root-daemon';ports=@{daemon=33001;hook=33002;https=33003}}
 [IO.File]::WriteAllText($startFile,($start|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
 $errorText=$null;$result=$null
 try{$result=Test-M6ListenerChain -StartFile $startFile -ListenerPid $listener -MaxHops 4 -Processes $rows}catch{$errorText=$_.Exception.Message}
 $ok=[bool]($result -and $result.ok)
 $reason=if($result){[string]$result.reason}else{''}
 $chainCount=if($result -and $result.chain){@($result.chain).Count}else{0}
 $passed=if($expectedReason){(-not $ok) -and ($reason -eq $expectedReason)}else{$ok -and $chainCount -eq $expectedChain}
 [pscustomobject]@{name=$name;passed=$passed;ok=$ok;reason=$reason;expectedReason=$expectedReason;chain=$chainCount;expectedChain=$expectedChain;error=$errorText}
}
$tBefore=[datetime]::UtcNow.AddMinutes(-11).ToUniversalTime().ToString('o')
$t0=[datetime]::UtcNow.AddMinutes(-10).ToUniversalTime().ToString('o')
$t1=[datetime]::UtcNow.AddMinutes(-9).ToUniversalTime().ToString('o')
$t2=[datetime]::UtcNow.AddMinutes(-8).ToUniversalTime().ToString('o')
$cases=@()
$cases+=Invoke-Case 'valid-chain' @(
 (New-Row 300001 1 $t0 'root-daemon'),
 (New-Row 300002 300001 $t1 'supervisor'),
 (New-Row 300003 300002 $t2 'daemon-worker')) 300003 '' 3
$cases+=Invoke-Case 'time-inversion' @(
 (New-Row 300001 1 $t0 'root-daemon'),
 (New-Row 300002 300001 $tBefore 'supervisor'),
 (New-Row 300003 300002 $t2 'daemon-worker')) 300003 'LISTENER_CHAIN_TIME_INVALID'
$cases+=Invoke-Case 'broken-chain' @(
 (New-Row 300001 1 $t0 'root-daemon'),
 (New-Row 300003 399999 $t2 'daemon-worker')) 300003 'LISTENER_CHAIN_BROKEN'
$cases+=Invoke-Case 'cycle-chain' @(
 (New-Row 300001 1 $t0 'root-daemon'),
 (New-Row 300002 300003 $t0 'supervisor'),
 (New-Row 300003 300002 $t0 'daemon-worker')) 300003 'LISTENER_CHAIN_CYCLE'
$cases+=Invoke-Case 'too-deep' @(
 (New-Row 300001 1 $t0 'root-daemon'),
 (New-Row 300006 300001 $t1 'hop4'),
 (New-Row 300007 300006 $t1 'hop3'),
 (New-Row 300008 300007 $t1 'hop2'),
 (New-Row 300009 300008 $t1 'hop1'),
 (New-Row 300010 300009 $t2 'daemon-worker')) 300010 'LISTENER_CHAIN_TOO_DEEP'
$cases+=Invoke-Case 'root-identity-mismatch' @(
 (New-Row 300001 1 $t0 'other-root'),
 (New-Row 300002 300001 $t1 'supervisor'),
 (New-Row 300003 300002 $t2 'daemon-worker')) 300003 'LISTENER_IDENTITY_MISMATCH'
$cases+=Invoke-Case 'listener-missing' @(
 (New-Row 300001 1 $t0 'root-daemon')) 300099 'LISTENER_IDENTITY_MISSING'
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $base 'result.json')
$cases|Format-Table -AutoSize|Out-String -Width 220
if(-not $passed){exit 1}
