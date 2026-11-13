$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https/rework2-recorder-sim'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$recorder=Join-Path $PSScriptRoot 'record-https-processes.ps1'
$stop=Join-Path $PSScriptRoot 'stop-https.ps1'
$global:simMode='recorder';$global:recorderCalls=0;$global:simRows=@();$global:simKilled=@();$global:simError=$null
function Get-CimInstance { [CmdletBinding()] param($ClassName,[string]$Filter)
 if($global:simMode -eq 'recorder'){$global:recorderCalls++;if($global:recorderCalls -gt 1){return @()}}
 if($Filter){$id=[int]([regex]::Match($Filter,'\d+').Value);return @($global:simRows|Where-Object ProcessId -eq $id)}
 return @($global:simRows)
}
function Get-NetTCPConnection { [CmdletBinding()] param($LocalPort,$State) return @() }
function Stop-Process { [CmdletBinding()] param([int]$Id,[switch]$Force)
 $global:simKilled+= $Id;$global:simRows=@($global:simRows|Where-Object ProcessId -ne $Id)
}
function Start-Sleep { param($Milliseconds) }
function Write-Case([string]$name,[datetime]$expectedTime,[string]$expectedCommand,[object[]]$rows,[int[]]$expectedKilled,[int[]]$forbiddenKilled){
 $root=Join-Path $base $name;[IO.Directory]::CreateDirectory($root)|Out-Null
 $global:simRows=@($rows);$global:simKilled=@();$global:simError=$null;$global:simMode='recorder';$global:recorderCalls=0
 $daemonRecord=[pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$expectedTime.ToUniversalTime().ToString('o');CommandLine=$expectedCommand}
 [IO.File]::WriteAllText((Join-Path $root 'start.json'),(@{daemonPid=300001;daemonCreationDate=$daemonRecord.CreationDate;daemonCommandLine=$expectedCommand;ports=@{daemon=33001;hook=33002;https=33003}}|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
 [IO.File]::WriteAllText((Join-Path $root 'resources.json'),('['+(ConvertTo-Json -InputObject $daemonRecord -Compress)+']'),[Text.UTF8Encoding]::new($false))
 try{& $recorder -Root $root -DaemonPid 300001 *> $null}catch{$global:simError=$_.Exception.Message}
 $recorded=@();if(Test-Path (Join-Path $root 'resources.json')){try{$parsed=Get-Content -Raw -Encoding UTF8 (Join-Path $root 'resources.json')|ConvertFrom-Json;$recorded=@($parsed)}catch{}}
 $global:simMode='stop'
 try{& $stop -Root $root *> $null}catch{if(-not $global:simError){$global:simError=$_.Exception.Message}}
 $killed=@($global:simKilled)
 $ok=$true
 foreach($id in $forbiddenKilled){if($killed -contains $id -or @($recorded|Where-Object ProcessId -eq $id).Count -gt 0){$ok=$false}}
 foreach($id in $expectedKilled){if($killed -notcontains $id){$ok=$false}}
 [pscustomobject]@{name=$name;passed=$ok;killed=$killed;recorded=@($recorded|ForEach-Object ProcessId);expectedKilled=$expectedKilled;forbidden=$forbiddenKilled;error=$global:simError}
}
$t0=[datetime]::UtcNow.AddMinutes(-5);$t1=$t0.AddMinutes(1);$t2=$t1.AddMinutes(1)
$cases=@()
$cases+=Write-Case 'unrelated-editor' $t0 'owned-daemon' @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0;CommandLine='owned-daemon';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300099;ParentProcessId=42;CreationDate=$t1;CommandLine=('editor.exe --file '+(Join-Path $base 'unrelated-editor')+'\notes.txt');Name='editor.exe'}) @(300001) @(300099)
$cases+=Write-Case 'normal-subtree' $t0 'owned-daemon' @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0;CommandLine='owned-daemon';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300002;ParentProcessId=300001;CreationDate=$t1;CommandLine='owned-child';Name='node.exe'},
 [pscustomobject]@{ProcessId=300003;ParentProcessId=300002;CreationDate=$t2;CommandLine='owned-grandchild';Name='node.exe'},
 [pscustomobject]@{ProcessId=300099;ParentProcessId=42;CreationDate=$t1;CommandLine=('editor.exe --file '+(Join-Path $base 'normal-subtree')+'\notes.txt');Name='editor.exe'}) @(300001,300002,300003) @(300099)
$cases+=Write-Case 'daemon-pid-reuse' $t0 'owned-daemon' @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t2;CommandLine='new-unrelated-daemon';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300099;ParentProcessId=42;CreationDate=$t1;CommandLine=('editor.exe --file '+(Join-Path $base 'daemon-pid-reuse')+'\notes.txt');Name='editor.exe'}) @() @(300099)
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 8|Set-Content -Encoding UTF8 (Join-Path $base 'recorder-to-stop-result.json')
$cases|Format-Table -AutoSize|Out-String -Width 180
if(-not $passed){exit 1}
