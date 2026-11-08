$ErrorActionPreference='Stop'
node m5/tests/m5-3h-r1-proof.mjs m5-3h-r1-final-gate.json m5-3h-r1-before-04.json m5-3h-r1-performance-06.json
if($LASTEXITCODE -ne 0){throw 'Convergence proof failed; preserve evidence'}
& "$PSScriptRoot/m5-3h-r1-health.ps1"
node m5/tests/m5-3h-r1-report.mjs
if($LASTEXITCODE -ne 0){throw 'Report generation failed'}
node m5/tests/m5-3h-r1-audit.mjs
if($LASTEXITCODE -ne 0){throw 'Final audit failed'}
& "$PSScriptRoot/m5-3h-r1-health.ps1"
