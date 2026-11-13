$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https-e2e/DS5-rework4b/negative/missing-root'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$recorder=Join-Path $PSScriptRoot 'record-https-processes.ps1'
function Invoke-Case([string]$name,$manifest,[string]$expectedReason){
 $root=Join-Path $base $name
 [IO.Directory]::CreateDirectory($root)|Out-Null
 $startFile=Join-Path $root 'start.json'
 if(Test-Path -LiteralPath $startFile){Remove-Item -LiteralPath $startFile -Force}
 if($null -ne $manifest){[IO.File]::WriteAllText($startFile,$manifest,[Text.UTF8Encoding]::new($false))}
 '[]'|Set-Content -Encoding UTF8 (Join-Path $root 'resources.json')
 $wrapper=Join-Path $base ($name+'-run.ps1')
 $caseResult=Join-Path $base ($name+'-wrapper-result.json')
 $wrapperText=@"
`$ErrorActionPreference='Stop'
`$global:stubCalls=0
function Get-CimInstance {param(`$ClassName) `$global:stubCalls++; if(`$global:stubCalls -gt 1){return @()}; return @([pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=[datetime]::UtcNow.AddMinutes(-2);CommandLine='unverified-daemon';Name='Paseo.exe'},[pscustomobject]@{ProcessId=300002;ParentProcessId=300001;CreationDate=[datetime]::UtcNow;CommandLine='unverified-child';Name='node.exe'})}
function Start-Sleep {param(`$Milliseconds)}
`$errorText=`$null
try{& '$($recorder -replace "'","''")' -Root '$($root -replace "'","''")' -DaemonPid 300001}catch{`$errorText=`$_.Exception.Message}
`$code=if(`$errorText){1}else{0}
@{error=`$errorText;code=`$code}|ConvertTo-Json|Set-Content -Encoding UTF8 '$($caseResult -replace "'","''")'
exit `$code
"@
 [IO.File]::WriteAllText($wrapper,$wrapperText,[Text.UTF8Encoding]::new($true))
 $out=Join-Path $base ($name+'.log')
 $process=Start-Process 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',$wrapper) -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError ($out+'.err')
 $timedOut=$false
 try{Wait-Process -Id $process.Id -Timeout 20 -ErrorAction Stop}catch{if(-not $process.HasExited){$timedOut=$true;try{Stop-Process -Id $process.Id -Force}catch{}}}
 $caseOutput=$null;if(Test-Path -LiteralPath $caseResult){try{$caseOutput=Get-Content -Raw -Encoding UTF8 $caseResult|ConvertFrom-Json}catch{}}
 $exitCode=if($timedOut){-999}elseif($null -ne $caseOutput){[int]$caseOutput.code}else{999}
 $text=''
 foreach($file in @($out,($out+'.err'))){if(Test-Path -LiteralPath $file){$text+=(Get-Content -Raw -LiteralPath $file)}}
 if($null -ne $caseOutput){$text+=[string]$caseOutput.error}
 $observed=@();try{$observed=@(Get-Content -Raw -Encoding UTF8 (Join-Path $root 'resources.json')|ConvertFrom-Json)}catch{}
 $childRegistered=@($observed|Where-Object{$_.ProcessId -eq 300002}).Count -gt 0
 $reasonMatched=$text -match [regex]::Escape($expectedReason)
 $passed=(-not $timedOut) -and ($exitCode -ne 0) -and $reasonMatched -and (-not $childRegistered)
 [pscustomobject]@{name=$name;passed=$passed;exitCode=$exitCode;timedOut=$timedOut;expectedReason=$expectedReason;reasonMatched=$reasonMatched;childRegistered=$childRegistered;observed=@($observed|ForEach-Object ProcessId)}
}
$cases=@()
$cases+=Invoke-Case 'missing-field' '{"daemonPid":300001}' 'ROOT_IDENTITY_MISSING'
$cases+=Invoke-Case 'empty-field' '{"daemonPid":300001,"daemonCreationDate":"","daemonCommandLine":"   "}' 'ROOT_IDENTITY_MISSING'
$cases+=Invoke-Case 'start-missing' $null 'START_MANIFEST_INVALID'
$cases+=Invoke-Case 'start-invalid' '{not-json' 'START_MANIFEST_INVALID'
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $base 'result.json')
$cases|Format-Table -AutoSize|Out-String -Width 200
if(-not $passed){exit 1}
