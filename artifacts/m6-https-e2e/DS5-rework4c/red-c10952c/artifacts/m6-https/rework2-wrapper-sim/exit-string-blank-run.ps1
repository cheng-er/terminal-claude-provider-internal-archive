$ErrorActionPreference='Stop'
function Start-Process { param($FilePath,$ArgumentList,$WindowStyle,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
 [IO.File]::WriteAllText($RedirectStandardOutput,'')
 [IO.File]::WriteAllText($RedirectStandardError,'')
 $p=[pscustomobject]@{Id=777777;ExitCode=' '}
 $p|Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
 if('' -ne ''){[IO.File]::WriteAllText((Join-Path 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4c\red-c10952c\artifacts\m6-https\rework2-wrapper-sim' 'logs/exit-string-blank.probe-exit.txt'),'')}
 $p
}
function Wait-Process { param($Id,$Timeout,$ErrorAction) }
& 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4c\red-c10952c\tests\m6\run-https-probe.ps1' -Root 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4c\red-c10952c\artifacts\m6-https\rework2-wrapper-sim' -Script 'C:\Users\程环宇\.paseo\worktrees\1qvms7fx\terminal-native-ds3b2-https-e2e-1112\artifacts\m6-https-e2e\DS5-rework4c\red-c10952c\tests\m6\probe-exit7.mjs' -Name 'exit-string-blank' -TimeoutSec 30
exit $LASTEXITCODE