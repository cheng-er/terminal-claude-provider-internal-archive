$ErrorActionPreference='Stop'
$listeners=@(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue)
$remaining=@(Get-CimInstance Win32_Process | Where-Object {
 if($_.Name -notin @('node.exe','Paseo.exe','msedge.exe') -or -not $_.CommandLine){return $false}
 $cmd=$_.CommandLine.Replace('\','/')
 $cmd.Contains('/paseo-home-r4') -or $cmd.Contains('/sol-registry') -or $cmd.Contains('.test-3f-bridge-') -or $cmd.Contains('/browser-profile-m5-2-r4') -or $cmd.Contains('m5-3f-owner-fixture.mjs') -or $cmd.Contains('m5-3f-holder.mjs') -or $cmd.Contains('m5-3f-query-failure.mjs') -or ($cmd.Contains('/m5/stage/terminal-chat/vendor-sync.mjs'))
})
$result=@{at=[DateTime]::UtcNow.ToString('o');listenerCount=$listeners.Count;remainingOwnedCount=$remaining.Count}
$result|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot '../../logs/m5-3f-post-test-health.json')
if($listeners.Count -or $remaining.Count){throw 'Post-test cleanup incomplete'}
Write-Output 'post-test listeners=0 remainingOwned=0'
