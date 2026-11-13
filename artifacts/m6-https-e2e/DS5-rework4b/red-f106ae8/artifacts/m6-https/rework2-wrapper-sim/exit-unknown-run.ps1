$ErrorActionPreference='Stop'
function Start-Process { param($FilePath,$ArgumentList,$WindowStyle,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
 [IO.File]::WriteAllText($RedirectStandardOutput,'')
 [IO.File]::WriteAllText($RedirectStandardError,'')
 $p=[pscustomobject]@{Id=777777;ExitCode=$null}
 $p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 $p
}
function Wait-Process { param($Id,$Timeout,$ErrorAction) }
& 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\tests\m6\run-https-probe.ps1' -Root 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\artifacts\m6-https\rework2-wrapper-sim' -Script 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4b\red-f106ae8\tests\m6\probe-exit7.mjs' -Name 'exit-unknown' -TimeoutSec 30