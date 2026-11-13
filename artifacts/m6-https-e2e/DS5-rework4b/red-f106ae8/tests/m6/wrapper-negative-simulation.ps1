$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https/rework2-wrapper-sim'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$root=$base
@{ports=@{daemon=1;hook=2;https=3}}|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $root 'run.json')
$wrapper=Join-Path $PSScriptRoot 'run-https-probe.ps1'
$cases=@()
function Invoke-Case([string]$name,[string]$script){
 $result=Join-Path $base ($name+'-result.json')
 [IO.File]::WriteAllText($result,'{"probeNonce":"stale"}',[Text.UTF8Encoding]::new($false))
 $out=Join-Path $base ($name+'.log')
 $oldErrorAction=$ErrorActionPreference;$ErrorActionPreference='Continue'
 & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $wrapper -Root $root -Script $script -Name $name -TimeoutSec 60 -ResultFile $result *> $out
 $code=$LASTEXITCODE
 $ErrorActionPreference=$oldErrorAction
 [pscustomobject]@{name=$name;exitCode=$code;nonzero=($code -ne 0)}
}
$cases+=Invoke-Case 'stale-exit7' (Join-Path $PSScriptRoot 'probe-exit7.mjs')
$cases+=Invoke-Case 'nonce-mismatch' (Join-Path $PSScriptRoot 'probe-wrong-nonce.mjs')
function Invoke-ExitUnknownCase([string]$name){
 $wrapper=Join-Path $base ($name+'-run.ps1')
 $probe=Join-Path $PSScriptRoot 'run-https-probe.ps1'
 $probePath=$probe -replace "'","''"
 $probeScript=(Join-Path $PSScriptRoot 'probe-exit7.mjs') -replace "'","''"
 $rootPath=$base -replace "'","''"
 $wrapperText=@"
`$ErrorActionPreference='Stop'
function Start-Process { param(`$FilePath,`$ArgumentList,`$WindowStyle,[switch]`$PassThru,`$RedirectStandardOutput,`$RedirectStandardError)
 [IO.File]::WriteAllText(`$RedirectStandardOutput,'')
 [IO.File]::WriteAllText(`$RedirectStandardError,'')
 `$p=[pscustomobject]@{Id=777777;ExitCode=`$null}
 `$p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 `$p
}
function Wait-Process { param(`$Id,`$Timeout,`$ErrorAction) }
& '$probePath' -Root '$rootPath' -Script '$probeScript' -Name '$name' -TimeoutSec 30
"@
 [IO.File]::WriteAllText($wrapper,$wrapperText,[Text.UTF8Encoding]::new($true))
 $out=Join-Path $base ($name+'.log')
 $process=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',$wrapper) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError ($out+'.err')
 $code=[int]$process.ExitCode
 [pscustomobject]@{name=$name;exitCode=$code;nonzero=($code -ne 0)}
}
$cases+=Invoke-ExitUnknownCase 'exit-unknown'
$passed=@($cases|Where-Object nonzero).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 (Join-Path $base 'wrapper-negative-result.json')
$cases|Format-Table -AutoSize|Out-String -Width 160
if(-not $passed){exit 1}
