# r5 三步回退：本轮事务 → 第 0b 步收敛 → 第 0 步配置。
# 由更新入口或手动回退入口在 Paseo 和 Claude 完全退出后调用。
param(
  [string]$ConfigFile = (Join-Path $PSScriptRoot 'next-deploy.json'),
  [Parameter(Mandatory)][string]$Log,
  [switch]$Rehearsal,
  [switch]$StopOnlineCoordinator
)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
$Node = 'C:\Program Files\nodejs\node.exe'
$spec = Join-Path $cfg.newCycle 'spec.json'
$names = Join-Path $cfg.newCycle 'names.json'
$guard = Join-Path $cfg.newTool 'deploy\rollback-registry-guard.mjs'
function Say($message) {
  $line = (Get-Date -Format 'HH:mm:ss') + '  ' + $message
  Write-Host $line
  Add-Content -LiteralPath $Log -Encoding UTF8 -Value $line
}
function Invoke-RegistryGuard([string]$Phase) {
  $guardArgs = @($Phase,'--spec',$spec,'--names',$names)
  if ($Rehearsal) { $guardArgs += '--rehearsal' }
  $checked = & $Node $guard @guardArgs
  $code = $LASTEXITCODE
  $checked | Add-Content -LiteralPath $Log -Encoding UTF8
  if ($code -ne 0) {
    Say '整树回写已阻止。保留当前登记及回退证据，见 rollback-registry-diff.json。'
    exit 72
  }
}
$actual = git -C $cfg.newTool rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -cne $cfg.newCommit -or @(git -C $cfg.newTool status --porcelain).Count) { Say 'r5 工具版本或工作树不符。'; exit 4 }
$s = Get-Content -LiteralPath $spec -Raw -Encoding UTF8 | ConvertFrom-Json
if ($s.globalHooks -ne 'remove') { Say '此轮 spec 不是 r5 remove。'; exit 4 }
$transaction = Join-Path $s.evidence 'transaction.json'
$receipt = Join-Path $s.evidence 'paused-config\snapshot.json'
if (Test-Path -LiteralPath $transaction) {
  $tx = Get-Content -LiteralPath $transaction -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($tx.status -ne 'rolledBack') {
    if ($StopOnlineCoordinator -and $tx.status -ne 'manualRequired') { Invoke-RegistryGuard 'stop-online' }
    Invoke-RegistryGuard 'rollback'
  }
  $tx = Get-Content -LiteralPath $transaction -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($tx.status -ne 'rolledBack') { Say 'r5 事务尚未 rolledBack。'; exit 62 }
  Say '第一步已完成，r5 事务状态 rolledBack。'
} else {
  Say '本轮无 r5 事务，恢复第 0b 步和第 0 步。'
}
Invoke-RegistryGuard 'quiescent'
$convergeArgs = @('-File',(Join-Path $PSScriptRoot 'step-0b-converge.ps1'),'-Spec',$spec,'-Node',$Node,'-Restore')
if ($Rehearsal) { $convergeArgs += '-Rehearsal' }
$convergence = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass @convergeArgs 2>&1 | ForEach-Object { "$_" }
$rc = $LASTEXITCODE
$convergence | Add-Content -LiteralPath $Log -Encoding UTF8
if ($rc -ne 0) { Say '第二步失败，保持 Paseo 关闭并审阅第 0b 步清单。'; exit 64 }
Say '第二步完成，已撤销第 0b 步。'
if (Test-Path -LiteralPath $receipt) {
  $output = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'step-0-paused-config.ps1') -Spec $spec -Node $Node -Restore 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $output | Add-Content -LiteralPath $Log -Encoding UTF8
  if ($code -ne 0) { Say '第三步失败，保持 Paseo 关闭并审阅快照及哈希。'; exit 63 }
  Say '第三步完成，已恢复暂停时的 config 原字节。'
} else {
  Say '第 0 步无快照，校验全部字节是否仍在原暂停基线。'
}
$baselineArgs = @('verify','--spec',$spec,'--names',$names)
if ($Rehearsal) { $baselineArgs += '--rehearsal' }
$verified = & $Node (Join-Path $cfg.newTool 'deploy\paused-baseline.mjs') @baselineArgs 2>&1 | ForEach-Object { "$_" }
$code = $LASTEXITCODE
$verified | Add-Content -LiteralPath $Log -Encoding UTF8
if ($code -ne 0) { Say '暂停基线的离线门禁或原 SHA 未通过。'; exit 65 }
Say '已核对暂停基线的离线门禁和原 SHA。'
exit 71
