$ErrorActionPreference='Stop'
$global:simMode='run-missing'
$global:simRows=@([pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate='2026-11-13T04:21:35.9842278Z';CommandLine='owned-daemon';Name='Paseo.exe'})
$global:simKilled=@()
function Start-Process { param($FilePath,$ArgumentList,$WindowStyle,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
 [IO.File]::WriteAllText($RedirectStandardOutput,'')
 if($global:simMode -eq 'ok'){[IO.File]::WriteAllText($RedirectStandardOutput,'{"ok":true}')}
 elseif($global:simMode -eq 'failed'){[IO.File]::WriteAllText($RedirectStandardError,'mock official shutdown failed')}
 elseif($global:simMode -eq 'rejected'){[IO.File]::WriteAllText($RedirectStandardError,'SHUTDOWN_TARGET_REJECTED:HOME_MISMATCH')}
 else{[IO.File]::WriteAllText($RedirectStandardError,'')}
 $p=[pscustomobject]@{Id=888888;ExitCode=$(if($global:simMode -eq 'ok'){0}elseif($global:simMode -eq 'rejected'){2}else{1})}
 $p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 $p
}
function Wait-Process { param($Id,$Timeout,$ErrorAction) if($global:simMode -eq 'timeout'){throw 'simulated timeout'} }
function Get-CimInstance { param($ClassName,$Filter,$ErrorAction)
 if($Filter){$id=[int]([regex]::Match($Filter,'\d+').Value);return @($global:simRows|Where-Object ProcessId -eq $id)}
 return @($global:simRows)
}
function Stop-Process { param($Id,[switch]$Force,$ErrorAction) $global:simKilled+=[int]$Id;$global:simRows=@($global:simRows|Where-Object{$_.ProcessId -ne [int]$Id}) }
function Get-NetTCPConnection { param($LocalPort,$State,$ErrorAction) return @() }
$errorText=$null
try{& 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\tests\m6\stop-https.ps1' -Root 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\artifacts\m6-https\rework4-official-failure\run-missing'}catch{$errorText=$_.Exception.Message}
@{killed=@($global:simKilled);error=$errorText}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\artifacts\m6-https\rework4-official-failure\run-missing\wrapper-result.json'
if($errorText){exit 1}