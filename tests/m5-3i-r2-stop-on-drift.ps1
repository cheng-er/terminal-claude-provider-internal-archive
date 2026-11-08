$ErrorActionPreference='Stop'
$taskM5=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskDriver=Get-CimInstance Win32_Process -Filter 'ProcessId=2708'
if(-not $taskDriver -or $taskDriver.CommandLine -notlike '*fcdc8994*r2-final2 full*' -or $taskDriver.CreationDate.ToUniversalTime().ToString('o') -notlike '2026-11-07T05:02:52*'){throw 'Driver identity mismatch'}
$taskParent=Get-CimInstance Win32_Process -Filter 'ProcessId=30296'
if(-not $taskParent -or $taskParent.CommandLine -notlike '*fcdc8994*r2-final2 full*'){throw 'Parent identity mismatch'}
$taskRecords=@($taskParent,$taskDriver)|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine
$taskRecords|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 -LiteralPath (Join-Path $taskM5 'logs/m5-3i-r2-drift-stop-identities.json')
$taskManifest=Join-Path $taskM5 'artifacts/runs/m5-3i-r2-final2-legacy-ui/manifest.json'
$taskLimit=(Get-Date).AddMinutes(15)
while(-not [IO.File]::Exists($taskManifest)){if((Get-Date) -gt $taskLimit){throw 'Current profile did not finish; no processes terminated'};Start-Sleep -Milliseconds 100}
# The current runner has already completed cleanup before writing its manifest.
# Stop only our verified queue, leaving unrelated writers/listeners untouched.
foreach($taskRecord in $taskRecords){
 $taskCurrent=Get-CimInstance Win32_Process -Filter "ProcessId=$($taskRecord.ProcessId)"
 if($taskCurrent){if($taskCurrent.CreationDate -ne $taskRecord.CreationDate -or $taskCurrent.CommandLine -ne $taskRecord.CommandLine){throw 'Process identity changed'};Stop-Process -Id $taskRecord.ProcessId -ErrorAction Stop}
}
@{at=[DateTime]::UtcNow.ToString('o');reason='test corpus changed during final matrix';profileManifest=$taskManifest;stopped=$taskRecords}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 -LiteralPath (Join-Path $taskM5 'logs/m5-3i-r2-drift-queue-stopped.json')
Write-Output 'current profile cleaned; owned queue stopped'
