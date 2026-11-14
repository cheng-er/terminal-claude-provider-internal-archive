$ErrorActionPreference = 'Stop'
$roots = @('D:\CCSwitch\tmp\d2-r1-1113-6bc217ad','D:\CCSwitch\tmp\d2-r1-1113-02af41c8')
$result = @{ok=$false;roots=@();realModelTurns=0;at=[DateTime]::UtcNow.ToString('o')}
foreach ($root in $roots) {
 $item = Get-Item -LiteralPath $root -Force
 if ($item.FullName -cne $root -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'ROOT_NOT_EXACT' }
 $markerPath = Join-Path $root '.d2-owner'
 $marker = Get-Content -Encoding UTF8 -LiteralPath $markerPath -Raw | ConvertFrom-Json
 if ([IO.Path]::GetFullPath($marker.root) -cne $root -or !$marker.id) { throw 'ROOT_OWNER_MISMATCH' }
 $markerHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash
 $writers = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 })
 if ($writers.Count) { throw 'OWNED_PROCESS_REMAINS' }
 $ports = Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'ports.json') -Raw | ConvertFrom-Json
 $allocated = @([int]$ports.daemonPort,[int]$ports.hookPort,[int]$ports.httpsPort)
 if (@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $allocated -contains $_.LocalPort }).Count) { throw 'OWNED_PORT_LISTENER_REMAINS' }
 $cases = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -eq 'main' -or $_.Name -like 'negative-*' })
 $verified = @()
 foreach ($case in $cases) {
  $journal = Get-Content -Encoding UTF8 -LiteralPath (Join-Path $case.FullName 'evidence/transaction.json') -Raw | ConvertFrom-Json
  if ($journal.status -ne 'rolledBack') { throw 'TRANSACTION_NOT_ROLLED_BACK' }
  $install = Join-Path $case.FullName 'install'
  $actualFiles = @(Get-ChildItem -LiteralPath $install -File -Recurse)
  if ($actualFiles.Count -ne @($journal.originalInstall.PSObject.Properties).Count) { throw 'INSTALL_FILE_COUNT' }
  foreach ($entry in $journal.originalInstall.PSObject.Properties) {
   if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $install $entry.Name)).Hash.ToLowerInvariant() -cne $entry.Value) { throw 'INSTALL_NOT_RESTORED' }
  }
  $verified += @{name=$case.Name;status=$journal.status;installFiles=$actualFiles.Count;installRestored=$true}
 }
 $targets = @('Paseo','tools','plugins','home') | ForEach-Object { Join-Path $root $_ }
 foreach ($case in $cases) { $targets += @(Join-Path $case.FullName 'install'); $targets += @(Join-Path $case.FullName 'settings.json'); $targets += @(Join-Path $case.FullName 'config.json') }
 $removed = @()
 foreach ($target in $targets) {
  if (!(Test-Path -LiteralPath $target)) { continue }
  $absolute = [IO.Path]::GetFullPath((Get-Item -LiteralPath $target -Force).FullName)
  if (!$absolute.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'CLEANUP_PATH_ESCAPE' }
  if ((Get-Item -LiteralPath $absolute -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'CLEANUP_LINK' }
  if ((Get-Item -LiteralPath $absolute).PSIsContainer -and @(Get-ChildItem -LiteralPath $absolute -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'CLEANUP_CHILD_LINK' }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash -cne $markerHash) { throw 'OWNER_CHANGED' }
  Remove-Item -LiteralPath $absolute -Recurse -Force
  if (Test-Path -LiteralPath $absolute) { throw 'CLEANUP_REMAINS' }
  $removed += $absolute
 }
 $result.roots += @{root=$root;ownerMarkerUnchanged=$true;remainingOwnedProcesses=0;allocatedPortListeners=0;transactions=$verified;removed=$removed;protectedBackupAndPrivateRetained=$true}
}
$result.ok=$true
[IO.File]::WriteAllText((Join-Path $roots[1] 'cleanup.json'),($result|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
$result | ConvertTo-Json -Depth 8
