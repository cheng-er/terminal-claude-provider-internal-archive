# r5 自动回退：停调用方 → 等 Paseo/Claude 退出 → 安静检查 → 三步回退。
param([switch]$NoPopup)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $here 'next-deploy.json'
$cfg = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
$CycleRoot = $cfg.newCycle
$Spec = Join-Path $CycleRoot 'spec.json'
$Node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $Spec)) { throw "找不到 r5 spec：$Spec" }
foreach ($k in @(Get-ChildItem env: | Where-Object { $_.Name -match '^(PASEO_|TERMINAL_CHAT_)' } | ForEach-Object Name)) { Remove-Item -LiteralPath "env:$k" -ErrorAction SilentlyContinue }
$Log = Join-Path $CycleRoot 'auto-rollback.log'
$Result = Join-Path $CycleRoot 'auto-rollback-RESULT.txt'
$Claude = 'C:\Program Files\nodejs\node_global\node_modules\@anthropic-ai\claude-code\bin\claude.exe'
$host.UI.RawUI.WindowTitle = 'M6 自动回退（不要关闭此窗口）'
function Say($m) { $line = (Get-Date -Format 'HH:mm:ss') + '  ' + $m; Write-Host $line; Add-Content -Encoding UTF8 -LiteralPath $Log -Value $line }
function Popup($title, $text) { if ($NoPopup) { return }; try { Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($text, $title) } catch { } }
function Finish($ok, $text, [int]$code=1) {
  Set-Content -Encoding UTF8 -LiteralPath $Result -Value ($(if ($ok) { 'OK' } else { 'STOPPED' }) + "`r`n" + $text)
  Say $text; Popup ('M6 回退：' + $(if ($ok) { '完成' } else { '已停下' })) $text; exit $code
}
function Busy {
  $procs = Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath,Name
  $paseo = @($procs | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('C:\Program Files\Paseo\', [StringComparison]::OrdinalIgnoreCase) })
  $claude = @($procs | Where-Object { $_.ExecutablePath -and [string]::Equals($_.ExecutablePath, $Claude, [StringComparison]::OrdinalIgnoreCase) })
  return @{ paseo = $paseo.Count; claude = $claude.Count }
}
Say "启动。CycleRoot=$CycleRoot"
Say '暂停会调用 paseo 的后台任务…'
$pc = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'pause-callers.ps1') 2>&1 | ForEach-Object { "$_" }; $pcCode = $LASTEXITCODE
$pc | ForEach-Object { Say "    $_" }
if ($pcCode -ne 0) { Finish $false '暂停后台任务失败，未做任何回退改动。' }
Say '等待：Paseo 完全退出、所有 Claude 结束（最多等 3 小时）。'
$deadline = (Get-Date).AddHours(3); $clearSince = $null; $last = ''
while ($true) {
  $b = Busy; $now = "Paseo 进程 $($b.paseo) 个，Claude 进程 $($b.claude) 个"
  if ($now -ne $last) { Say $now; $last = $now }
  if ($b.paseo -eq 0 -and $b.claude -eq 0) { if (-not $clearSince) { $clearSince = Get-Date; Say '都已退出，再观察 60 秒…' } elseif (((Get-Date) - $clearSince).TotalSeconds -ge 60) { break } } else { $clearSince = $null }
  if ((Get-Date) -gt $deadline) { Finish $false '等了 3 小时仍未全部退出，未做任何改动。' }
  Start-Sleep -Seconds 5
}
$quiet = $false
for ($i = 1; $i -le 6 -and -not $quiet; $i++) {
  Say "安静检查（第 $i 次，连续 90 秒）…"
  $q = & $Node (Join-Path $here 'quiet-check.mjs') $Spec 90 2>&1 | ForEach-Object { "$_" }; $qc = $LASTEXITCODE
  $q | ForEach-Object { Say "    $_" }
  if ($qc -eq 0) { $quiet = $true } else { Start-Sleep -Seconds 20 }
}
if (-not $quiet) { Finish $false '等不到安静（是谁见 auto-rollback.log），未做任何改动。保持 Paseo 关闭，叫回主会话。' }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'rollback-steps.ps1') -ConfigFile $ConfigFile -Log $Log -StopOnlineCoordinator
$code = $LASTEXITCODE
Say "回退步骤退出码 $code"
if ($code -eq 71) { Finish $true "已回到上线前的已暂停状态。后台调用方仍暂停，请主会话核对后恢复。恢复会话请在普通 PowerShell 运行 claude --resume $($cfg.mainSession)。" 71 }
Finish $false "回退停下（退出码 $code）。保持 Paseo 关闭，保留本轮证据。请在普通 PowerShell 运行 claude --resume $($cfg.mainSession)。" $code