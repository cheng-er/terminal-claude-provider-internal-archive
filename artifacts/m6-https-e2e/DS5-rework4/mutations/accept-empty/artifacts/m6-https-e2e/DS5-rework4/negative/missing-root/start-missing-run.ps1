$ErrorActionPreference='Stop'
$global:stubCalls=0
function Get-CimInstance {param($ClassName) $global:stubCalls++; if($global:stubCalls -gt 1){return @()}; return @([pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=[datetime]::UtcNow.AddMinutes(-2);CommandLine='unverified-daemon';Name='Paseo.exe'},[pscustomobject]@{ProcessId=300002;ParentProcessId=300001;CreationDate=[datetime]::UtcNow;CommandLine='unverified-child';Name='node.exe'})}
function Start-Sleep {param($Milliseconds)}
$errorText=$null
try{& 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4\mutations\accept-empty\tests\m6\record-https-processes.ps1' -Root 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4\mutations\accept-empty\artifacts\m6-https-e2e\DS5-rework4\negative\missing-root\start-missing' -DaemonPid 300001}catch{$errorText=$_.Exception.Message}
$code=if($errorText){1}else{0}
@{error=$errorText;code=$code}|ConvertTo-Json|Set-Content -Encoding UTF8 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4\mutations\accept-empty\artifacts\m6-https-e2e\DS5-rework4\negative\missing-root\start-missing-wrapper-result.json'
exit $code