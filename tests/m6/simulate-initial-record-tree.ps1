$ErrorActionPreference='Stop'
$base=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../artifacts/m6-https-e2e/DS5-rework4b/negative/initial-record-tree'))
[IO.Directory]::CreateDirectory($base)|Out-Null
$source=Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'start-https.ps1')
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count -gt 0){throw ('start-https.ps1 parse failed: '+($errors[0].Message))}
$functions=$ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in @('Add-ProcessRecord','Record-Tree')},$true)
if(@($functions).Count -ne 2){throw 'Expected Add-ProcessRecord and Record-Tree in start-https.ps1'}
foreach($function in $functions){Invoke-Expression $function.Extent.Text}
. (Join-Path $PSScriptRoot 'https-process-identity.ps1')
$recordTree=$functions|Where-Object Name -eq 'Record-Tree'|Select-Object -First 1
$newInterface=@($recordTree.Parameters|ForEach-Object{$_.Name.VariablePath.UserPath}) -contains 'StartFile'
$recordNames=@('Paseo.exe','node.exe','conhost.exe','esbuild.exe','cmd.exe')
$global:simRows=@()
function Get-CimInstance {param($ClassName) return @($global:simRows)}
function Invoke-Case([string]$name,[string]$expectedReason,[object[]]$initial,[object[]]$rows,[int[]]$mustContain,[int[]]$mustNotContain){
 $root=Join-Path $base $name;[IO.Directory]::CreateDirectory($root)|Out-Null
 $startFile=Join-Path $root 'start.json'
 $rootRecord=@($initial|Where-Object{$_.ProcessId -eq 300001})[0]
 $start=@{daemonPid=300001;daemonCreationDate=$rootRecord.CreationDate;daemonCommandLine=$rootRecord.CommandLine;ports=@{daemon=33001;hook=33002;https=33003}}
 [IO.File]::WriteAllText($startFile,($start|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
 $script:resources=New-Object System.Collections.Generic.List[object]
 foreach($record in $initial){$script:resources.Add($record)}
 $global:simRows=@($rows)
 $errorText=$null
 try{if($newInterface){Record-Tree -StartFile $startFile}else{Record-Tree 300001}}catch{$errorText=$_.Exception.Message}
 $observed=@($script:resources.ToArray()|ForEach-Object{[int]$_.ProcessId})
 $reasonMatched=if($expectedReason){[bool]($errorText -match [regex]::Escape($expectedReason))}else{[bool](-not $errorText)}
 $containsOk=$true;foreach($id in $mustContain){if($observed -notcontains $id){$containsOk=$false}}
 $excludesOk=$true;foreach($id in $mustNotContain){if($observed -contains $id){$excludesOk=$false}}
 $passed=$reasonMatched -and $containsOk -and $excludesOk
 [pscustomobject]@{name=$name;passed=$passed;error=$errorText;expectedReason=$expectedReason;observed=$observed;mustContain=$mustContain;mustNotContain=$mustNotContain}
}
$t0=[datetime]::UtcNow.AddMinutes(-5)
$t1=$t0.AddMinutes(1)
$cases=@()
$reusedOld=[pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0.ToUniversalTime().ToString('o');CommandLine='owned-daemon'}
$cases+=Invoke-Case 'reused-root-pid' 'ROOT_IDENTITY_MISMATCH' @($reusedOld) @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=[datetime]::UtcNow;CommandLine='unrelated-reused-root';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300099;ParentProcessId=300001;CreationDate=[datetime]::UtcNow.AddSeconds(1);CommandLine='unrelated-child';Name='node.exe'}) @() @(300099)
$earlyRoot=[pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0.ToUniversalTime().ToString('o');CommandLine='owned-daemon'}
$cases+=Invoke-Case 'child-before-parent' '' @($earlyRoot) @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0;CommandLine='owned-daemon';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300098;ParentProcessId=300001;CreationDate=$t0.AddMinutes(-5);CommandLine='early-child';Name='node.exe'},
 [pscustomobject]@{ProcessId=300099;ParentProcessId=300098;CreationDate=$t1;CommandLine='under-early-child';Name='node.exe'}) @() @(300098,300099)
$normalRoot=[pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0.ToUniversalTime().ToString('o');CommandLine='owned-daemon'}
$cases+=Invoke-Case 'normal-child' '' @($normalRoot) @(
 [pscustomobject]@{ProcessId=300001;ParentProcessId=1;CreationDate=$t0;CommandLine='owned-daemon';Name='Paseo.exe'},
 [pscustomobject]@{ProcessId=300002;ParentProcessId=300001;CreationDate=$t1;CommandLine='owned-child';Name='node.exe'}) @(300002) @()
$passed=@($cases|Where-Object passed).Count -eq $cases.Count
@{passed=$passed;interface=if($newInterface){'StartFile'}else{'rootPid'};cases=$cases}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $base 'result.json')
$cases|Format-Table -AutoSize|Out-String -Width 200
if(-not $passed){exit 1}
