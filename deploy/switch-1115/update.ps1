# 终端 Claude 一键更新（桌面快捷方式「更新终端Claude」双击运行，在 Paseo 之外）。
# 检查无终端对话 → 暂停飞书等调用方 → 退出 Paseo → 等所有 Claude 退出 → 安静检查 → update-steps.ps1
# → 重开 Paseo、核对就绪及自检、在线 verify、归档测试对话，再恢复调用方。
param([switch]$NoPopup)  # 由桌面端 Sol 自动运行时不弹窗（弹窗会阻塞脚本直到有人点确定）；结果看 update-RESULT.txt
$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
foreach ($k in @(Get-ChildItem env: | Where-Object { $_.Name -match '^(PASEO_|TERMINAL_CHAT_)' } | ForEach-Object Name)) { Remove-Item -LiteralPath "env:$k" -ErrorAction SilentlyContinue }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $here 'next-deploy.json'
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigFile | ConvertFrom-Json
$Node = 'C:\Program Files\nodejs\node.exe'
$Paseo = 'C:\Program Files\Paseo\resources\bin\paseo.cmd'
$PaseoExe = 'C:\Program Files\Paseo\Paseo.exe'
$Claude = 'C:\Program Files\nodejs\node_global\node_modules\@anthropic-ai\claude-code\bin\claude.exe'
$SmokeWorkspace = 'wks_8c9aefa704dbd362'
$Log = Join-Path $cfg.newCycle 'update.log'
$host.UI.RawUI.WindowTitle = '终端 Claude 更新（不要关闭此窗口）'
# 清掉上一次运行留下的结论文件，免得被当成本次结果（验收 B2-5）
foreach ($old in @((Join-Path $env:TEMP 'update-RESULT.txt'), (Join-Path $cfg.newCycle 'update-RESULT.txt'))) { Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue }
function Say($m) { $line = (Get-Date -Format 'HH:mm:ss') + '  ' + $m; Write-Host $line; if (Test-Path -LiteralPath (Split-Path $Log)) { Add-Content -Encoding UTF8 -LiteralPath $Log -Value $line } }
function Popup($title, $text) { if ($NoPopup) { return }; try { Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($text, $title) } catch { } }
function Finish($ok, $text, [int]$code=1) { Say $text; Set-Content -Encoding UTF8 -LiteralPath (Join-Path (Split-Path $Log) 'update-RESULT.txt') -Value ($(if ($ok) { 'OK' } else { 'STOPPED' }) + "`r`n" + $text) -ErrorAction SilentlyContinue; Popup ('终端 Claude 更新：' + $(if ($ok) { '完成' } else { '已停下' })) $text; exit $(if ($ok) { 0 } else { $code }) }
function Busy { $p = Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath,Name; @{ paseo = @($p | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('C:\Program Files\Paseo\', [StringComparison]::OrdinalIgnoreCase) }).Count; claude = @($p | Where-Object { $_.ExecutablePath -and [string]::Equals($_.ExecutablePath, $Claude, [StringComparison]::OrdinalIgnoreCase) }).Count } }

# 0. 先核对配置和两个工具版本（不通过就什么都不碰，连 Paseo 也不关）
foreach ($pair in @(@($cfg.prevTool, $cfg.prevCommit), @($cfg.newTool, $cfg.newCommit))) {
  $h = (git -C $pair[0] rev-parse HEAD 2>$null); $d = @(git -C $pair[0] status --porcelain 2>$null).Count
  if ($pair[1] -notmatch '^[0-9a-f]{40}$' -or $h -ne $pair[1] -or $d -ne 0) { $Log = Join-Path $env:TEMP 'terminal-claude-update.log'; Finish $false "更新配置未就绪或工具版本不符（$($pair[0]) @ $h，期望 $($pair[1])，未提交 $d 项）。未做任何改动。" }
}
# 准备新一轮目录（只建一次）
if (-not (Test-Path -LiteralPath (Join-Path $cfg.newCycle 'spec.json'))) {
  $o = & $Node (Join-Path $here 'mkspec-next.cjs') $cfg.prevCycle $cfg.newCycle $cfg.prevTool $cfg.newTool 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { $Log = Join-Path $env:TEMP 'terminal-claude-update.log'; Finish $false ("准备新一轮目录失败，未做改动：" + ($o -join ' ')) }
}
Say "开始更新：$($cfg.label)"

# 1. 不能有正在运行的「终端 Claude」对话（空闲的可以，由部署工具的门禁再判；r3 那次两个空闲旧对话在场也成功了）。
#    Paseo 没开时不调 paseo ls（它会自动拉起 daemon）；开着但 ls 失败就停下，不放行。
#    provider 形如 terminal-claude/<模型>；PS 5.1 里 ConvertFrom-Json 的数组要先落变量再展开（验收 B-1）。
$terminalChats = @()
if ((Busy).paseo) {
  # -g 全部目录，--background 含后台智能体；默认 ls 只列当前目录的前台对话，会漏掉别的项目正在跑的子任务
  $raw = & $Paseo ls -g --background --json 2>$null | Out-String
  if ($LASTEXITCODE -ne 0) { Finish $false '查询 Paseo 对话列表失败，未做任何改动。' }
  try { $parsed = $raw | ConvertFrom-Json } catch { Finish $false '解析 Paseo 对话列表失败，未做任何改动。' }
  foreach ($x in $parsed) { if ("$($x.provider)" -like 'terminal-claude*') { $terminalChats += $x } }
}
Say ("终端 Claude 对话（未归档）{0} 个：{1}" -f $terminalChats.Count, (($terminalChats | ForEach-Object { "$($_.name)[$($_.status)]" }) -join '、'))
$busyChats = @($terminalChats | Where-Object { $_.status -notin @('idle', 'closed', 'error') })
if ($busyChats.Count) { Finish $false ("有 {0} 个「终端 Claude」对话正在运行：{1}。请等它们结束（或停止）后再双击更新。未做任何改动。" -f $busyChats.Count, (($busyChats | ForEach-Object { $_.name }) -join '、')) }
# 1b. 关 Paseo 会杀掉所有正在跑的智能体（任何类型），有就停下（验收 B2-4）
$busyAgents = @(); foreach ($x in $parsed) { if ($x.status -in @('running', 'busy', 'initializing')) { $busyAgents += $x } }
if ($busyAgents.Count) { Finish $false ("Paseo 里还有 {0} 个智能体在运行：{1}。关 Paseo 会中断它们，请等它们结束后再更新。未做任何改动。" -f $busyAgents.Count, (($busyAgents | ForEach-Object { "$($_.name)" + '(' + "$($_.id)".Substring(0, 8) + ')' }) -join '、')) }
# 1c. 卡在「关闭超时」且对话没归档的记录，部署工具会拒绝解除（CT_AGENT_NOT_ARCHIVED，验收 B2-2）；提前停下，不暂停飞书
$liveIds = @{}; foreach ($x in $parsed) { $liveIds["$($x.id)"] = $true }
$stuck = @()
foreach ($f in @(Get-ChildItem -LiteralPath 'D:\CCSwitch\RemoteAgent\terminal-chat-state\terminal-chat-registry\managed' -Filter '*.json' -ErrorAction SilentlyContinue)) {
  try { $r = Get-Content -Raw -Encoding UTF8 -LiteralPath $f.FullName | ConvertFrom-Json } catch { continue }
  if ($r.state -eq 'close-timeout' -and $r.agentId -and $liveIds.ContainsKey("$($r.agentId)")) { $stuck += $r }
}
if ($stuck.Count) { Finish $false ("有 {0} 个「终端 Claude」对话卡在关闭超时且没归档：{1}。请先在 Paseo 打开它的终端处理（有后台任务的等任务结束），再归档该对话，然后重新更新。未做任何改动。" -f $stuck.Count, (($stuck | ForEach-Object { $_.title }) -join '、')) }

# 关闭 Paseo 以前记录当前 agent 归档和全部终端的原始 JSON。
$cycle = (Resolve-Path -LiteralPath $cfg.newCycle).Path
$runState = Join-Path $cycle 'run-state.json'
if (Test-Path -LiteralPath $runState) { Finish $false '本轮已有运行状态，请先审阅证据和事务。' }
$proof = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $here 'step-0b-converge.ps1') -Capture -Spec (Join-Path $cfg.newCycle 'spec.json') -Node $Node 2>&1 | ForEach-Object { "$_" }
$proofCode = $LASTEXITCODE
$proof | ForEach-Object { Say "    $_" }
if ($proofCode -ne 0) { Finish $false '第 0b 步采证失败，未暂停调用方或关闭 Paseo。' }
try {
  $record = ($proof -join "`n") | ConvertFrom-Json -ErrorAction Stop
  $s = Get-Content -LiteralPath (Join-Path $cycle 'spec.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  $capture = Join-Path $s.evidence 'archive-proof\capture.json'
  $in = [IO.File]::OpenRead($capture)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $captureSha = ([BitConverter]::ToString($sha.ComputeHash($in)) -replace '-', '').ToLowerInvariant() }
  finally { $in.Dispose(); $sha.Dispose() }
  if (-not $record.ok -or $captureSha -cne $record.captureSha256) { throw 'CONVERGENCE_CAPTURE_SHA_MISMATCH' }
  $state = @{version=1;cycle=$cycle;captureSha256=$captureSha} | ConvertTo-Json -Compress
  $out = [IO.File]::Open($runState,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($state + "`n")
    $out.Write($bytes,0,$bytes.Length)
    $out.Flush($true)
  } finally { $out.Dispose() }
  Say "本轮采证 SHA256 $captureSha"
} catch {
  Finish $false "保存本轮采证 SHA 失败：$($_.Exception.Message)。调用方和 Paseo 状态未改动。"
}
# 2. 暂停飞书桥接、守望、保活
$pc = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'pause-callers.ps1') 2>&1 | ForEach-Object { "$_" }; $pcCode = $LASTEXITCODE
$pc | ForEach-Object { Say "    $_" }
if ($pcCode -ne 0) { Finish $false '暂停后台任务失败，未做任何改动。' }

# 3. 退出 Paseo（先正常关窗口，再停后台服务）
if ((Busy).paseo) {
  Say '正在退出 Paseo…'
  Get-Process -Name Paseo -ErrorAction SilentlyContinue | ForEach-Object { [void]$_.CloseMainWindow() }
  Start-Sleep -Seconds 5
  & $Paseo daemon stop 2>&1 | ForEach-Object { Say "    $_" }
}
Say '等待：Paseo 完全退出、所有 Claude 结束（Paseo 普通终端里的主会话请先 /exit，最多等 1 小时）。'
$deadline = (Get-Date).AddHours(1); $since = $null; $last = ''
while ($true) {
  $b = Busy; $now = "Paseo 进程 $($b.paseo) 个，Claude 进程 $($b.claude) 个"
  if ($now -ne $last) { Say $now; $last = $now }
  if ($b.paseo -eq 0 -and $b.claude -eq 0) { if (-not $since) { $since = Get-Date; Say '都已退出，再观察 60 秒…' } elseif (((Get-Date) - $since).TotalSeconds -ge 60) { break } } else { $since = $null }
  if ((Get-Date) -gt $deadline) { Finish $false '等了 1 小时仍有 Paseo 或 Claude 没退出，未做任何改动。飞书机器人仍暂停：叫回主会话恢复。' }
  Start-Sleep -Seconds 5
}
# 部署开始前停下时：没改任何东西，重开 Paseo、恢复飞书等调用方，让一切回到更新前
function Restore-Before($text) {
  Say '未做改动，恢复原状：重开 Paseo、恢复飞书等后台任务…'
  if ((Busy).paseo -eq 0) { Start-Process explorer.exe -ArgumentList ('"' + $PaseoExe + '"'); Start-Sleep -Seconds 15 }  # 经桌面外壳启动，不继承调用方环境
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'resume-callers.ps1') 2>&1 | ForEach-Object { Say "    $_" }
  Finish $false ($text + ' 已重开 Paseo 并恢复飞书机器人。')
}
# 用 .NET 直接算 SHA256（Get-FileHash 在别的程序拉起的 PowerShell 里可能加载失败返回空，11-16 实际发生）
try {
  $fs = [IO.File]::OpenRead($PaseoExe)
  try { $hash = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($fs)) -replace '-', '').Substring(0, 8) } finally { $fs.Dispose() }
} catch { $hash = "读取失败：$($_.Exception.Message)" }
if ($hash -ne $cfg.paseoPin) { Restore-Before "Paseo 安装版与审过的版本不一致（$hash），未做任何改动。" }
$quiet = $false
for ($i = 1; $i -le 6 -and -not $quiet; $i++) {
  Say "安静检查（第 $i 次，连续 90 秒）…"
  $q = & $Node (Join-Path $here 'quiet-check.mjs') (Join-Path $cfg.newCycle 'spec.json') 90 2>&1 | ForEach-Object { "$_" }; $qc = $LASTEXITCODE
  $q | ForEach-Object { Say "    $_" }
  if ($qc -eq 0) { $quiet = $true } else { Start-Sleep -Seconds 20 }
}
if (-not $quiet) { Restore-Before '等不到安静（是谁见 update.log），未做任何改动。' }

# 4. 固定步骤
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $here 'update-steps.ps1') -ConfigFile $ConfigFile -Log $Log
$code = $LASTEXITCODE
Say "固定步骤退出码 $code"
if ($code -eq 71) { Finish $false '固定步骤失败，已核对回到已暂停。Paseo 已关闭，调用方仍暂停。' 71 }
if ($code -ne 0 -and $code -ne 72 -and (Test-Path -LiteralPath (Join-Path $s.evidence 'paused-baseline.json'))) {
  Say '固定步骤异常退出，按已保存的暂停基线执行回退。'
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $here 'rollback-steps.ps1') -ConfigFile $ConfigFile -Log $Log
  $recovery = $LASTEXITCODE
  if ($recovery -eq 71) { Finish $false '固定步骤异常退出，已核对回到已暂停。Paseo 已关闭，调用方仍暂停。' 71 }
  Finish $false "固定步骤异常退出，回退未通过（退出码 $recovery）。保留证据交主会话核对。" 72
}
if ($code -ne 0) { Finish $false "固定步骤停下（退出码 $code）。保持 Paseo 关闭，保留证据交主会话核对。" $code }

function Archive-Smoke {
  if (-not $smokeStarted -or $smokeArchived) { return $true }
  if (-not $agentId) {
    if (-not (Busy).paseo) { return $false }
    $raw = & $Paseo ls -g --background --json 2>$null | Out-String
    if ($LASTEXITCODE -ne 0) { return $false }
    $listed = $raw | ConvertFrom-Json -ErrorAction Stop
    $ownedAgents = @($listed | Where-Object { $_.name -ceq $smokeTitle })
    if ($ownedAgents.Count -eq 0) { return $true }
    if ($ownedAgents.Count -ne 1) { return $false }
    $id = $ownedAgents[0].id
  } else { $id = $agentId }
  if ($id -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$') { return $false }
  & $Paseo archive $id 2>&1 | ForEach-Object { Say "    $_" }
  if ($LASTEXITCODE -ne 0) { return $false }
  $managed = Join-Path $s.registry 'managed'
  $deadline = (Get-Date).AddSeconds(30)
  do {
    $open = @(Get-ChildItem -LiteralPath $managed -Filter '*.json' -ErrorAction Stop | ForEach-Object {
      $row = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      if ($row.agentId -eq $id -and $row.state -ne 'archived') { $row }
    })
    if (-not $open.Count) { return $true }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Stop-UpdatePaseo {
  $installed = 'C:\Program Files\Paseo\'
  if ((Busy).paseo) {
    $procs = Get-CimInstance Win32_Process -Filter "Name='Paseo.exe'" | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installed,[StringComparison]::OrdinalIgnoreCase)
    }
    foreach ($proc in $procs) {
      $window = Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
      if ($window -and $window.Path -eq $proc.ExecutablePath) { [void]$window.CloseMainWindow() }
    }
    & $Paseo daemon stop 2>&1 | ForEach-Object { Say "    $_" }
  }
  $until = (Get-Date).AddSeconds(90)
  do {
    $b = Busy
    if (-not $b.paseo -and -not $b.claude) { return $true }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $until)
  return $false
}

function Recover-OnlineFailure($message, [switch]$Rehearsal) {
  Say "在线阶段失败：$message"
  if ($callersRestoring) {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $here 'pause-callers.ps1') 2>&1 | ForEach-Object { Say "    $_" }
    if ($LASTEXITCODE -ne 0) { Finish $false '调用方未能重新暂停，回退未通过。保留日志核对。' 72 }
  }
  try {
    if (-not (Archive-Smoke)) { Say '自动自检对话未确认归档；回退将按实际登记执行门禁。' }
  } catch { Say "归档自检对话异常：$($_.Exception.Message)" }
  try {
    if (-not (Stop-UpdatePaseo)) { Finish $false '在线阶段失败且未能安静退出。保持调用方暂停，保留证据。' 72 }
  } catch { Finish $false "在线阶段失败且退出检查异常：$($_.Exception.Message)。保持调用方暂停。" 72 }
  $recoverArgs = @('-File',(Join-Path $here 'rollback-steps.ps1'),'-ConfigFile',$ConfigFile,'-Log',$Log,'-StopOnlineCoordinator')
  if ($Rehearsal) { $recoverArgs += '-Rehearsal' }
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass @recoverArgs
  $code = $LASTEXITCODE
  Say "在线失败回退退出码 $code"
  if ($code -eq 71) { Finish $false '在线阶段失败，已核对回到已暂停。Paseo 已关闭，调用方仍暂停。' 71 }
  Finish $false "在线失败回退未通过（退出码 $code）。保持 Paseo 关闭和调用方暂停，保留证据。" 72
}

# 5. 开 Paseo，自检和在线校验通过后恢复调用方。
$callersRestoring = $false
$smokeStarted = $false
$smokeArchived = $false
$agentId = $null
$smokeTitle = '更新自检 ' + [guid]::NewGuid().ToString('N')
try {
  $b2 = & $Node (Join-Path $cfg.newTool 'deploy\rollback-registry-guard.mjs') save-online --spec (Join-Path $cfg.newCycle 'spec.json') --names (Join-Path $cfg.newCycle 'names.json')
  $b2Code = $LASTEXITCODE
  $b2 | Add-Content -LiteralPath $Log -Encoding UTF8
  if ($b2Code -ne 0) { throw '保存在线前登记基线失败。' }
  Say '重新打开 Paseo…'
  Start-Process explorer.exe -ArgumentList ('"' + $PaseoExe + '"') -ErrorAction Stop
  Start-Sleep -Seconds 15
  $ready = $false
  for ($i = 0; $i -lt 35 -and -not $ready; $i++) {
    $pl = & $Paseo provider ls --json 2>$null | Out-String
    if ($LASTEXITCODE -eq 0) { try { $pp = $pl | ConvertFrom-Json -ErrorAction Stop; foreach ($x in $pp) { if ($x.provider -eq 'terminal-claude' -and $x.status -eq 'available') { $ready = $true } } } catch { } }
    if (-not $ready) { Start-Sleep -Seconds 3 }
  }
  if (-not $ready) { throw '2 分钟内终端 Claude provider 未就绪。' }
  Say '自检：新建「终端 Claude」测试对话…'
  $t0 = Get-Date
  $smokeStarted = $true
  $run = & $Paseo run --provider terminal-claude --workspace $SmokeWorkspace --cwd 'D:\CCSwitch' --title $smokeTitle --wait-timeout 180s --json '只回复：切换检查完成' 2>$null | Out-String
  $smokeRunCode = $LASTEXITCODE
  $secs = [int]((Get-Date) - $t0).TotalSeconds
  $agent = $run | ConvertFrom-Json -ErrorAction Stop
  $agentId = $agent.agentId
  $reply = if ($agentId) { & $Paseo logs $agentId 2>$null | Out-String } else { '' }
  $smokeOk = $smokeRunCode -eq 0 -and $agent.status -eq 'completed' -and $reply -match '(?m)^切换检查完成\s*$'
  Say ("自检对话：状态 {0}，用时 {1} 秒，回复{2}" -f $agent.status, $secs, $(if ($smokeOk) { '正确' } else { '不对' }))
  $vo = & $Node (Join-Path $cfg.newTool 'deploy\terminal-chat-deploy.mjs') verify --online --spec (Join-Path $cfg.newCycle 'spec.json') --existing-server-names (Join-Path $cfg.newCycle 'names.json') 2>&1 | ForEach-Object { "$_" }
  $vc = $LASTEXITCODE
  $vo | Add-Content -Encoding UTF8 -LiteralPath $Log
  Say "在线 verify 退出码 $vc"
  $smokeArchived = Archive-Smoke
  if (-not ($smokeOk -and $vc -eq 0 -and $smokeArchived)) { throw "在线自检未通过（回复正确 $smokeOk，在线校验 $vc，已归档 $smokeArchived）。" }
  $callersRestoring = $true
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $here 'resume-callers.ps1') 2>&1 | ForEach-Object { Say "    $_" }
  if ($LASTEXITCODE -ne 0) { throw '调用方恢复未完成。' }
} catch {
  Recover-OnlineFailure $_.Exception.Message
}
Finish $true "更新完成：Paseo 已重新打开，自检对话 $secs 秒内正确回复并已归档，在线校验通过，调用方已恢复。"
