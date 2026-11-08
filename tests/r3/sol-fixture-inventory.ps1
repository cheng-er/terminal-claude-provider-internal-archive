$ErrorActionPreference='Stop'
$fixture=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'fixture'))
$targets=@(Get-ChildItem -LiteralPath $fixture -Directory -Filter 'm4-rehearsal-*')
$rows=@(foreach($d in $targets){
 $resolved=[IO.Path]::GetFullPath($d.FullName)
 if(-not $resolved.StartsWith($fixture+[IO.Path]::DirectorySeparatorChar)){throw 'Outside fixture'}
 $files=@(Get-ChildItem -LiteralPath $resolved -Recurse -File)
 @{directory=$d.Name;fileCount=$files.Count;bytes=($files|Measure-Object Length -Sum).Sum;files=@($files|ForEach-Object {@{path=$_.FullName.Substring($fixture.Length+1);bytes=$_.Length}})}
})
$inventory=Join-Path $PSScriptRoot '../../logs/m5-2-r4-fixture-deletion-inventory.json'
$rows | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 -LiteralPath $inventory
$lines=@('','## 返工 2（Sol）','','### N-3 删除前清单','', '以下目录已先登记完整文件路径和体积，不读取配置内容；完整清单：`logs/m5-2-r4-fixture-deletion-inventory.json`。','', '|目录|文件数|字节数|','|---|---:|---:|')
foreach($r in $rows){$lines+='|'+$r.directory+'|'+$r.fileCount+'|'+$r.bytes+'|'}
$lines | Add-Content -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot '../../M5-2-实施报告.md')
# Inventory and report are committed to disk before deleting only the named copies.
foreach($d in $targets){$resolved=[IO.Path]::GetFullPath($d.FullName);if(-not $resolved.StartsWith($fixture+[IO.Path]::DirectorySeparatorChar)){throw 'Outside fixture'};Remove-Item -LiteralPath $resolved -Recurse -Force}
Write-Output "removed=$($targets.Count); inventory=$inventory"
