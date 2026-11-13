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
 [pscustomobject]@{name=$name;exitCode=$code;nonzero=($code -ne 0);passed=($code -ne 0)}
}
$cases+=Invoke-Case 'stale-exit7' (Join-Path $PSScriptRoot 'probe-exit7.mjs')
$cases+=Invoke-Case 'nonce-mismatch' (Join-Path $PSScriptRoot 'probe-wrong-nonce.mjs')
function Invoke-ExitCase([string]$name,[string]$exitExpr,[string]$exitFileContent,[int]$expectedCode,[bool]$expectUnknown){
 $runFile=Join-Path $base ($name+'-run.ps1')
 $probe=Join-Path $PSScriptRoot 'run-https-probe.ps1'
 $probeScript=Join-Path $PSScriptRoot 'probe-exit7.mjs'
 $template=@'
$ErrorActionPreference='Stop'
function Start-Process { param($FilePath,$ArgumentList,$WindowStyle,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
 [IO.File]::WriteAllText($RedirectStandardOutput,'')
 [IO.File]::WriteAllText($RedirectStandardError,'')
 $p=[pscustomobject]@{Id=777777;ExitCode=__EXIT__}
 $p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 if('__EXITFILE__' -ne ''){[IO.File]::WriteAllText((Join-Path '__ROOT__' 'logs/__NAME__.probe-exit.txt'),'__EXITFILE__')}
 $p
}
function Wait-Process { param($Id,$Timeout,$ErrorAction) }
& '__PROBE__' -Root '__ROOT__' -Script '__SCRIPT__' -Name '__NAME__' -TimeoutSec 30
exit $LASTEXITCODE
'@
 $text=$template.Replace('__EXIT__',$exitExpr).Replace('__EXITFILE__',$exitFileContent).Replace('__ROOT__',($base -replace "'","''")).Replace('__PROBE__',($probe -replace "'","''")).Replace('__SCRIPT__',($probeScript -replace "'","''")).Replace('__NAME__',$name)
 [IO.File]::WriteAllText($runFile,$text,[Text.UTF8Encoding]::new($true))
 $out=Join-Path $base ($name+'.log')
 $process=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',$runFile) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError ($out+'.err')
 $code=[int]$process.ExitCode
 $textOut=''
 foreach($file in @($out,($out+'.err'))){if(Test-Path -LiteralPath $file){$textOut+=(Get-Content -Raw -LiteralPath $file)}}
 $unknown=($textOut -match 'PROBE_EXIT_UNKNOWN')
 $passed=if($expectUnknown){($code -ne 0) -and $unknown}else{($code -eq $expectedCode)}
 [pscustomobject]@{name=$name;exitCode=$code;nonzero=($code -ne 0);expected=$expectedCode;expectUnknown=$expectUnknown;unknownMarker=$unknown;passed=$passed}
}
$cases+=Invoke-ExitCase 'exit-unknown' '$null' '' 1 $true
$cases+=Invoke-ExitCase 'exit-fraction' '0.4' '' 1 $true
$cases+=Invoke-ExitCase 'exit-boolean' '$false' '' 1 $true
$cases+=Invoke-ExitCase 'exit-string-number' "'0'" '' 1 $true
$cases+=Invoke-ExitCase 'exit-string-blank' "' '" '' 1 $true
$cases+=Invoke-ExitCase 'exit-file-overflow' '$null' '99999999999' 1 $true
$cases+=Invoke-ExitCase 'exit-int-zero' '0' '' 0 $false
$cases+=Invoke-ExitCase 'exit-int-seven' '7' '' 7 $false
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 (Join-Path $base 'wrapper-negative-result.json')
$cases|Format-Table -AutoSize|Out-String -Width 160
if(-not $passed){exit 1}
