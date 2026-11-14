# Remove only this marked rehearsal's generated executable/config copies.
# Private stores, backups, raw journals and protected snapshots are retained.
$ErrorActionPreference = 'Stop'
$root = 'D:\CCSwitch\tmp\d2-1113-a2f0d6c4'
$markerPath = Join-Path $root '.d2-owner'
$marker = Get-Content -Encoding UTF8 -LiteralPath $markerPath -Raw | ConvertFrom-Json
$audit = Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'final-check.json') -Raw | ConvertFrom-Json
if ($marker.root -cne $root -or !$audit.ok -or [DateTime]::UtcNow - [DateTime]::Parse($audit.at).ToUniversalTime() -gt [TimeSpan]::FromMinutes(30)) { throw 'FRESH_FINAL_AUDIT_REQUIRED' }
$ownerHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash
$writers = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($writers.Count) { throw 'OWNED_WRITER_STILL_PRESENT' }
$targets = @('Paseo','tools','plugins','home','terminal-chat') | ForEach-Object { Join-Path $root $_ }
$targets += @(Get-ChildItem -LiteralPath (Join-Path $root 'scenarios') -Directory -Recurse | Where-Object { $_.Name -eq 'install' -or ($_.Name -eq 'stage' -and $_.Parent.Name -eq 'traditional') } | Select-Object -ExpandProperty FullName)
$removed = @()
foreach ($target in $targets) {
 if (!(Test-Path -LiteralPath $target)) { continue }
 $item = Get-Item -LiteralPath $target -Force
 $absolute = [IO.Path]::GetFullPath($item.FullName)
 if (!$absolute.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'UNSAFE_CLEANUP_TARGET' }
 $links = @(Get-ChildItem -LiteralPath $absolute -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
 if ($links.Count) { throw 'LINK_IN_CLEANUP_TARGET' }
 if ((Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash -cne $ownerHash) { throw 'OWNER_CHANGED' }
 Remove-Item -LiteralPath $absolute -Recurse -Force
 if (Test-Path -LiteralPath $absolute) { throw 'CLEANUP_TARGET_REMAINS' }
 $removed += $absolute
}
$ports = Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'ports.json') -Raw | ConvertFrom-Json
$allocated = @([int]$ports.daemonPort,[int]$ports.hookPort,[int]$ports.httpsPort,58565)
$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $allocated -contains $_.LocalPort })
if ($listeners.Count) { throw 'OWNED_PORT_LISTENER_REMAINS' }
$result = @{ok=$true;removed=$removed;protectedBackupAndPrivateRetained=$true;ownerMarkerUnchanged=((Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash -ceq $ownerHash);ownedPortListeners=@();at=[DateTime]::UtcNow.ToString('o')}
[IO.File]::WriteAllText((Join-Path $root 'cleanup.json'),($result|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
$result | ConvertTo-Json -Depth 5
