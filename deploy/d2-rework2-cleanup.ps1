$ErrorActionPreference='Stop'
$root='D:\CCSwitch\tmp\d2-r2-1113-3d9b5e72'
$markerPath=Join-Path $root '.d2-owner'
$marker=Get-Content -Encoding UTF8 -LiteralPath $markerPath -Raw|ConvertFrom-Json
if([IO.Path]::GetFullPath($marker.root) -cne $root -or !$marker.id -or (Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'ROOT_OWNER_REQUIRED'}
$ownerHash=(Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash
$writers=@(Get-CimInstance Win32_Process|Where-Object{$_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0})
if($writers.Count){throw 'OWNED_PROCESS_REMAINS'}
$ports=Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'ports.json') -Raw|ConvertFrom-Json
$rot=Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'rotation-ports.json') -Raw|ConvertFrom-Json
$allocated=@([int]$ports.daemonPort,[int]$ports.hookPort,[int]$ports.httpsPort,[int]$rot.daemonPort,[int]$rot.hookPort,[int]$rot.httpsPort)
if(@(Get-NetTCPConnection -State Listen -ErrorAction Stop|Where-Object{$allocated -contains $_.LocalPort}).Count){throw 'OWNED_LISTENER_REMAINS'}
foreach($file in @('evidence/main/transaction.json','evidence/main-02/transaction.json','rotation/evidence/transaction.json','evidence/old-final-stop/transaction.json')){$t=Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root $file) -Raw|ConvertFrom-Json;if($t.status -notin @('rolledBack','complete')){throw 'TRANSACTION_UNFINISHED'}}
foreach($case in @(@{install='install';journal='evidence/main-02/transaction.json'},@{install='rotation/install';journal='rotation/evidence/transaction.json'})){
 $t=Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root $case.journal) -Raw|ConvertFrom-Json
 $install=Join-Path $root $case.install
 if(@(Get-ChildItem -LiteralPath $install -File -Recurse).Count -ne @($t.originalInstall.PSObject.Properties).Count){throw 'INSTALL_COUNT_MISMATCH'}
 foreach($entry in $t.originalInstall.PSObject.Properties){if((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $install $entry.Name)).Hash.ToLowerInvariant() -cne $entry.Value){throw 'INSTALL_NOT_RESTORED'}}
}
$removed=@()
foreach($relative in @('Paseo','tools','plugins','home','install','rotation/install','rotation/home','rotation/settings.json','rotation/config.json','fake/fake.mjs','fake/terminal-mcp-client.mjs','tmp','project')){
 $target=[IO.Path]::GetFullPath((Join-Path $root $relative));if(!(Test-Path -LiteralPath $target)){continue}
 if(!$target.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or (Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'UNSAFE_CLEANUP_PATH'}
 if((Get-Item -LiteralPath $target).PSIsContainer -and @(Get-ChildItem -LiteralPath $target -Force -Recurse|Where-Object{$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw 'CLEANUP_CHILD_LINK'}
 if((Get-FileHash -Algorithm SHA256 -LiteralPath $markerPath).Hash -cne $ownerHash){throw 'OWNER_CHANGED'}
 Remove-Item -LiteralPath $target -Recurse -Force
 if(Test-Path -LiteralPath $target){throw 'CLEANUP_REMAINS'}
 $removed+=$target
}
$result=@{ok=$true;root=$root;remainingOwnedProcesses=0;allocatedPortListeners=0;removed=$removed;ownerMarkerUnchanged=$true;protectedBackupAndPrivateRetained=$true;at=[DateTime]::UtcNow.ToString('o')}
[IO.File]::WriteAllText((Join-Path $root 'cleanup.json'),($result|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
$result|ConvertTo-Json -Depth 6
