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
$passed=@($cases|Where-Object nonzero).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 (Join-Path $base 'wrapper-negative-result.json')
$cases|Format-Table -AutoSize|Out-String -Width 160
if(-not $passed){exit 1}
