$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https/rework1-stop-simulation'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$stopScript=Join-Path $PSScriptRoot 'stop-https.ps1'
$global:simRows=@();$global:simKilled=@();$global:simStopCalled=$false
function Get-CimInstance { [CmdletBinding()] param($ClassName,[string]$Filter)
 if($Filter){$id=[int]([regex]::Match($Filter,'\d+').Value);return @($global:simRows|Where-Object ProcessId -eq $id)}
 return @($global:simRows)
}
function Get-NetTCPConnection { [CmdletBinding()] param($LocalPort,$State) return @() }
function Stop-Process { [CmdletBinding()] param([int]$Id,[switch]$Force)
 $global:simKilled+= $Id;$global:simStopCalled=$true
 $global:simRows=@($global:simRows|Where-Object ProcessId -ne $Id)
}
function Write-RunRoot([string]$name,[datetime]$recordTime,[datetime]$rootTime,[string]$rootCommand,[bool]$includeChild){
 $root=Join-Path $base $name;[IO.Directory]::CreateDirectory($root)|Out-Null
 @{ports=@{daemon=33001;hook=33002;https=33003}}|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $root 'start.json')
 $record=[pscustomobject]@{ProcessId=100001;ParentProcessId=1;CreationDate=$recordTime.ToUniversalTime().ToString('o');CommandLine=$rootCommand}
 $json='['+(ConvertTo-Json -InputObject $record -Compress)+']'
 [IO.File]::WriteAllText((Join-Path $root 'resources.json'),$json,[Text.UTF8Encoding]::new($false))
 $global:simRows=@([pscustomobject]@{ProcessId=100001;ParentProcessId=1;CreationDate=$rootTime;CommandLine=$rootCommand;Name='node.exe'})
 if($includeChild){$global:simRows+=,[pscustomobject]@{ProcessId=100002;ParentProcessId=100001;CreationDate=$rootTime.AddMinutes(1);CommandLine='owned-child';Name='node.exe'}}
 return $root
}
function Invoke-Case([string]$name,[string]$root,[int[]]$expected,[bool]$expectError){
 $global:simKilled=@();$global:simStopCalled=$false;$global:simError=$null
 try{& $stopScript -Root $root *> $null}catch{$global:simError=$_.Exception.Message}
 $actual=@($global:simKilled)
 $ok=($actual.Count -eq $expected.Count -and @($actual|Where-Object{$expected -contains $_}).Count -eq $expected.Count -and [bool]$global:simError -eq $expectError)
 [pscustomobject]@{name=$name;passed=$ok;killed=$actual;expected=$expected;error=$global:simError}
}
$cases=@()
$now=[datetime]::UtcNow
$cases+=Invoke-Case 'pid-reuse-unrelated' (Write-RunRoot 'pid-reuse-unrelated' $now.AddDays(-1) $now 'original-owned-process' $true) @() $false
$root=Write-RunRoot 'normal-owned-tree' $now.AddMinutes(-2) $now.AddMinutes(-2) 'owned-root' $true
$cases+=Invoke-Case 'normal-owned-tree' $root @(100001,100002) $false
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;cases=$cases}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $base 'simulation-result.json')
$cases|Format-Table -AutoSize|Out-String -Width 160
if(-not $passed){exit 1}
