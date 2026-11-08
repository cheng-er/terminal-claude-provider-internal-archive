$ErrorActionPreference='Stop'
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'r4-run-ui.ps1') -Raw -Encoding UTF8
$start=$source.IndexOf(" Run-PS 'pre-stop-web'")
$end=$source.IndexOf(" Run-Background-PS 'start-hooks-1'")
$source=$source.Substring(0,$start)+$source.Substring($end)
$target=Join-Path $PSScriptRoot 'r4-ui-remaining.ps1'
[IO.File]::WriteAllText($target,$source,[Text.UTF8Encoding]::new($false))
& $target
