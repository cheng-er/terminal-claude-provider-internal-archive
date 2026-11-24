# M6 D1 部署工具

此目录在安装目录外运行。候选产品固定为 `4abf9f6f4595beaa188a7adc8162af8201e0243d:stage/terminal-chat`（307 文件），不修改产品代码。D1 只做合成文件事务测试；D2 和生产切换须分别验收。

用户先交接、结束并归档旧受管对话和传统终端，完全退出 Paseo。在普通 PowerShell 中运行本目录的 `terminal-chat-deploy.ps1`。工具从不启动 Paseo、coordinator、bridge 或 Claude，也不按端口/进程名结束进程。旧 coordinator 通过匹配 lock、PID、CreationDate 和完整命令行指纹后写产品 stop-request 停止；无身份或超时直接拒绝。新 coordinator 在用户启动 Paseo 后由产品 managed-boot/hook 拉起。

所有路径通过 JSON 显式提供，示意如下（需用户按本轮实际位置建立；不是可直接批准的生产配置）：

```json
{
  "home": "C:\\Users\\程环宇",
  "source": "C:\\Users\\程环宇\\.paseo\\worktrees\\1qvms7fx\\terminal-native-deploy-d1-1113\\stage\\terminal-chat",
  "install": "D:\\CCSwitch\\RemoteAgent\\terminal-chat",
  "state": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state",
  "registry": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\terminal-chat-registry",
  "oldRuntime": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\terminal-chat-runtime.json",
  "legacyManifest": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\backup-manifest.json",
  "settings": "C:\\Users\\程环宇\\.claude\\settings.json",
  "config": "C:\\Users\\程环宇\\.paseo\\config.json",
  "backup": "D:\\CCSwitch\\RemoteAgent\\m6-d1-backup-NEW-CYCLE",
  "evidence": "D:\\CCSwitch\\RemoteAgent\\m6-d1-evidence-NEW-CYCLE",
  "privateRoot": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-private",
  "paseoInstallRoot": "C:\\Program Files\\Paseo",
  "reviewedCli": "C:\\Users\\程环宇\\.paseo\\worktrees\\1qvms7fx\\terminal-native-deploy-d1-1113\\artifacts\\m6\\integrated-ebb9\\reviewed-cli.json",
  "nodePath": "C:\\Program Files\\nodejs\\node.exe",
  "claudePath": "C:\\Program Files\\nodejs\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
  "claudeMinVersion": "2.1.330",
  "httpsPort": 18470
}
```

`ExistingServerNames` 可选，传入时使用指定 JSON 数组文件中的名字计算审阅指纹，省略时按空数组 `[]` 计算。

spec 可选 `globalHooks`，缺省不改变现有行为：

- 不写或 `"keep"`：三条 command 钩子照旧迁到 registry runtime，三条 http 钩子原样保留。
- `"remove"`：在同一事务里移除本安装的 6 条用户级全局钩子（SessionStart/UserPromptSubmit/SessionEnd 的 command，MessageDisplay/Stop/StopFailure 的 http）。command 需逐字符等于 v1 manifest 的 `owned.command` 或 r4 部署时仅替换 registry runtime 路径后的原值，三条 command 使用同一原值。HTTP URL 需逐字符等于 `http://127.0.0.1:<runtime hookPort>/terminal-chat/<事件>`，headers、allowedEnvVars 和 timeout 也须与部署原值一致。疑似本工具但被改过的条目会以事件名和原因阻断。6 条全部存在才移除，全部不存在时保留 settings 原字节，部分存在或重复会阻断。预览列出事件、类型、依据和原值 SHA-256，纳入 reviewHash。
- 写 settings 前校验候选为合法 JSON，并逐字节核对候选等于原文件删除登记区间后的内容。journal 的 `globalHooks.deletions` 登记原文件 SHA-256 与暂停、最终两步各自的半开字节区间，偏移均基于同一份原文件。目标钩子清空的组或事件随之删除，原有空组和非目标字节保留。
- remove 回退预览列出将恢复、合并或覆盖 settings 的方式及备份路径。执行时先把当前原字节另存到本轮受保护的 `backup/settings-before-rollback-<时间戳>.json`，回退输出和 journal 记录路径与 SHA-256。原文件未编辑时按 journal 恢复切换前的字节。可合并的独立编辑保留当前 UTF-8 BOM 和统一的换行风格。文件损坏或使用混合换行时，另存最新文件后恢复 journal 的原字节。预览后再编辑文件须重新预览。
- verify（含 `-Online`）断言全局钩子已移除、runtime 的 `hookPort` 保留、安装目录 `hook-settings.mjs` 仍能生成 6 条私有钩子，并报告实际移除条数。

```powershell
$entry = '<本工作树>\deploy\terminal-chat-deploy.ps1'
$argsForCycle = @{ Spec='<绝对路径>\spec.json'; ExistingServerNames='<绝对路径>\names.json'; Node='C:\Program Files\nodejs\node.exe' }
& $entry -Phase preflight @argsForCycle
& $entry -Phase preview @argsForCycle
# 人工审阅 evidence/preview.json；逐字复制本轮 reviewHash。
& $entry -Phase apply -Apply -ReviewHash '<preview.reviewHash>' @argsForCycle
& $entry -Phase verify @argsForCycle
# 用户启动 Paseo；通过产品入口创建新 agent，拉起新 coordinator 后：
& $entry -Phase verify -Online @argsForCycle
# 回退前：归档新插件对话、退出所有 Paseo/bridge/launcher/Claude。
& $entry -Phase rollback @argsForCycle
# 审阅 evidence/rollback-preview.json（包含本轮 registry 和配置哈希）。
& $entry -Phase rollback -Apply -ReviewHash '<rollback-preview.reviewHash>' @argsForCycle
```

`preview` 是默认阶段；`apply` 未带 `-Apply` 仍只预览。`-Preview` 可显式要求预览，不能和 `-Apply` 同用。`rollback` 默认只预览。JSON 与可读摘要输出到控制台，阶段记录写 `evidence/`。退出码 0=该阶段完成，1=预检阻断，2=操作失败。失败后不盲重试 apply，保留事务和备份，先审阅 rollback。工具不会自动回滚以掩盖失败。

`preflight` 列出 managed 和传统活跃记录；`close-timeout`、未完成 takeover、坏 JSON、unknown/in-flight native 收据均阻断。生产 `daemon.mcp` 只读，未设 enabled 按 beta.2 默认 true，injectIntoAgents 必须 true；不添加 daemon.mcp 键。证据见 `artifacts/m6-d1/installed-audit.json`。

原字节存 `backup/objects/*.bin`（当前用户 owner + 受保护单条 FullControl DACL），文件内容可能含原配置和 registry 中的私密数据，不能放进 Git 或公开日志。公开事务仅含路径和哈希。每步在写前登记 before/after 哈希、保存原字节，写前再比较、写后读回；apply 中断可从已登记步骤逆向回退。对于配置的第三方并发修改，回退执行三方逆向合并；terminal-claude provider 或本工具插件项被改则拒绝覆盖。

旧配置 manifest 原字节进入受保护备份；部署时替换为 v2 supersession 记录，targets 改到 registry runtime。旧 v1 rollback 因版本不符拒绝，不能绕过本入口执行。回退恢复此次切换前的 manifest 原字节和 ACP provider；更早的 M4 original 不变、不用于本次代码回退。代码回退唯一基线是此次备份的原字节，不是历史 m5-7-b。

回退在原 registry 目录内恢复切换前一致快照；回退前的整个 registry 另存受保护快照，供审计和后续处置。回退不会改 Paseo 的 agent 存储，新的 `plugin:` 句柄不会变回 ACP；先归档新对话。privateRoot 的 TLS 和 run 材料保留在原 ACL 下，工具不自动清除；要销毁需另行审批。无法只撤 runtime 而保留新代码，因为旧 runtime 缺 `paseoCli`。

OpenSSL 固定 Git 路径与 SHA256；CA 私钥签叶后即删，临时 leaf 私钥只在 privateRoot/signing-* 下，签发结束清理源文件；正式 leaf 在产品 `privateRoot/<id>/`。签发前只读一次当前时间，向下取整到秒，CA/leaf 共用显式 `-not_before/-not_after`，差值恰为 365 天，不使用存在跨秒竞态的 `-days 365`。签后先按产品相同规则核验 CA/leaf 窗口，失败不 provision；`maxValidityMs=31536000000` 不放宽。verify 输出具体到期 UTC；轮换使用当前部署的 `renew-tls` 子事务及其独立 review hash，命令见下文与树根 `M6-切换手册.md`。TLS 绑定 registry 的 realpath/dev/inode，不可整体移动 registry 或在签发后复制它冒充原目录。

演练必须加 `-Rehearsal`，并在 spec 加 `rehearsalRoot`；所有可写路径须位于该独立根，拒绝真实 `.paseo`、`.claude`、生产代码和状态目录，拒绝链接和路径重叠。不要把合成状态放在本工作树下（本工作树在真实 `.paseo/worktrees`）。现有离线测试用 `D:/CCSwitch/tmp/m6-d1/<UUID>`，不连接任何端口。

preflight 读取 OS 进程/监听/保留端口；不会连接端口。preflight 可能清理本工具残留锁，并写 lock-recovery 和事务记录；只在 journal 全字段匹配且确认原 owner 已不存在或 PID 已复用时回收，不是纯只读检查。verify 默认离线校验，`-Online` 只读新进程、lock、MCP status 和日志，不发送 MCP 或用户消息。真实模型和完整 UI、传统终端、停止与重开、长时间并行属于 D2/正式发布门槛，不能用 verify 成功代替。

返工 1 的恢复规则：每个工具锁在 journal 中先登记事务 ID、PID、CreationDate、命令行指纹和 token 哈希，再以 wx 落盘。Ctrl+C/SIGINT、SIGTERM、SIGHUP/关窗口、SIGBREAK 尽量标记 interrupted 并释放自有锁；强杀/断电则由下一次 preflight/rollback 回收。只有锁与本事务 journal 全字段匹配，且查询确认 PID 不存在或已经被不同 CreationDate 的进程复用时才删除。不按 mtime/超时推定死亡。活 owner、他人锁、身份不全均拒绝；保留 lock/journal，按输出核对精确身份，通过正常产品路径收拢活进程，身份不明交主会话，勿手删。再次 preflight 回收后会明确要求先审阅 rollback，不能继续 apply。

coordinator 的离线定时上界为连接超时 15000 ms 加退避 30000 ms（不含不可界定的文件 IO 和 shutdown 工作）。工具取 `2*45000+30000=120000 ms`，可由 spec `stopTimeoutMs` 显式设为更大的整数。成功将 stopElapsedMs 写 journal；超时无 kill，保留证据并说明正常停止后先 rollback。D2 必须实测实际停止耗时。

所有进程路径先 Windows 绝对化、统一分隔符/大小写、消除点段和尾分隔符；命令行各路径参数同样规范化。进程清单不排除任何固定 PID；需要排除只能在 spec `excludePids` 显式列出。不要用它忽略待确认的产品进程。

rollback 预览列出 installDifferences：未登记的额外文件/改动会阻断执行，须审查来源；属于本事务的新增文件由 ops 逆向删除。回退结束核完整安装树等于 originalInstall，不静默保留插件缓存。preview.targets 显示正式 provider/env、三条 hook（remove 模式另有 `targets.globalHooks` 六条待移除项及原值哈希）、runtime 新字段、manifest、每个代码文件目标哈希；私钥/token/TLS ref 只显示生成状态或哈希。

`verify -Online` 对 config.json 只做工具拥有字段的语义比较：provider command/env、extends/options 的移除状态、pluginsEnabled、本工具 plugin 条目。对 settings.json 比较三事件中带 `--terminal-chat-owned-v1` 的 command hook 全部属性及其所在组的 matcher 等作用域；允许无关 hook、其他设置和 JSON 排版变化，拥有 hook 被修改、删除或重复仍拒绝。`globalHooks: "remove"` 的事务还会拒绝重新出现的六条 owned 钩子（含三条 http），并核对 runtime `hookPort` 与私有 `hook-settings.mjs` 生成路径。离线 verify 继续逐字节核最终配置。D2 观察实际启动改写，不假定发生或不发生。

apply 和执行 rollback 的前提是 PowerShell CIM 可读取工具自身 PID、CreationDate 和完整命令行；查询失败或身份不全报 `TOOL_PROCESS_IDENTITY_UNAVAILABLE`，在摘 hook、写 stop-request、创建备份之前拒绝。持锁时还会重新查询身份；中途失败按原事务恢复规则处理，不能用固定 PID 或进程名绕过。rollback 预览不要求获取写锁。

D2 只在 `-Rehearsal` 下允许安装副本 pin：安装根必须在 rehearsalRoot 内，只将原审核 descriptor 的安装路径和 file URL 整体映射到副本；其他字段逐项保持原审核基线，物理哈希仍逐文件检查。生产不接受重定位。真实账户 home 的拒绝规则使用 OS 账户资料，避免隔离 USERPROFILE 被误当成真实 home。

`renew-tls` 是独立阶段，默认预览，`-Apply -ReviewHash` 才执行；先结束/归档会话、排空收据、退出 daemon/bridge/Claude；活 coordinator 由工具本身核实身份并正常停止，不要求用户或 harness 预先绕停。工具创建带 parentTransactionId 的续期子事务；签发仍用固定 OpenSSL、365天窗口和原 private store/ACL，写前备份、写后校验。原 registry inode 不变。私密旧材料保留，不自动销毁。`verify` 检查最新未撤销的 runtime 操作，并输出 certificateRemainingDays，≤30天提示 TLS_RENEWAL_DUE；过期材料仍由产品拒绝，不降级，并显示续期预览命令。

```powershell
# 使用当前部署同一组 argsForCycle；先读续期预览再执行：
& $entry -Phase renew-tls @argsForCycle
& $entry -Phase renew-tls -Apply -ReviewHash '<renew-tls-preview.reviewHash>' @argsForCycle
& $entry -Phase verify @argsForCycle
```

apply/rollback/renew-tls 仅放行本次核实并停止的 owner 的停止差异：该 PID 日志保持原前缀、逐行有效 JSON 且仅 stop/log-counters/log-dropped 序列；既存 MCP status 只能变成本 owner 的 MCP_COORDINATOR_STOPPED，context 只能清 ready/nonce；本 owner 生命周期内、原内容匹配的单份 HookInteractions owner 文件只能删除。前后哈希、追加字节数、精确 owner 和原始停止时间戳写 journal.coordinatorStops；原 bytes 进入保护备份。其他 PID 日志、轮换/裁剪、未知事件、前缀改写或其余状态变化均报 STALE_REGISTRY，不重新拍快照绕比较。源码审计见 artifacts/m6-d2/rework1/stop-write-audit.md。

续期中断时 verify 明确报 TLS_RENEWAL_INCOMPLETE，不自动恢复。`rollback-tls` 默认预览，确认本轮 review hash 后只逆序撤最近的续期子事务（要求完整静止）；之后原部署仍可 verify。完整 `rollback` 按同一操作链先撤续期、再撤代码/原 runtime/配置，并恢复原一致 registry。不能跳过子事务、手改 runtime 或删除未知收据。

若完整 rollback 已开始并被中断，误执行 rollback-tls 不会把部分回退的父事务标回 applied；父事务保留 interrupted，仍须完成完整 rollback。`d2-harness.mjs` 的 stop-owner 只供标注的辅助收拢场景；D2 返工主循环不调用它。

根据 D2 最新裁定，演练不登录、不运行真实模型。spec 可显式提供 rehearsalFakeClaude（sha256、script、scriptSha256、state），且 fake 可执行文件/脚本/状态全部在 rehearsalRoot 内；工具重新核文件哈希，生产拒绝该字段。该模式使用产品已有的可执行文件 SHA256 策略及独占 Node 副本运行 fake fixture，预览明确标为 FAKE_ONLY_HASH_POLICY；不代表签名模式或真实模型验收通过。正常部署继续使用 Anthropic 签名与最低版本策略。

`d2-*.mjs`、`d2-console-controller.ps1`、`d2-cleanup.ps1` 是本轮获批 R 的演练辅助脚本，包含固定 owner 根、端口和证据定位，不是新的生产部署入口；历史 prepare 步骤包括范围调整前获批的 exe 副本准备。R 已清理可执行/配置副本，保留受保护备份和私密材料，不能在该根直接重跑或销毁。新一轮演练须另建独占根并重审边界；正式操作仍只用 `terminal-chat-deploy.ps1`。

离线 suite 的推荐复现（两版**串行**；可以在非 Git 目录，也可以继承 Paseo 终端环境）：

```powershell
node '<工作树>\deploy\run-tests.mjs'
& 'D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe' '<工作树>\deploy\run-tests.mjs'
# 仅明确要求重新生成公开阶段证据时，传入全新绝对输出根：
node '<工作树>\deploy\run-tests.mjs' --evidence-root '<绝对路径>\fresh-run'
```

不要对 run-tests.mjs 再加 `--test`；runner 会拒绝递归调用。直接 `node --test --test-concurrency=1 deploy/deployment.test.mjs deploy/global-hooks.test.mjs deploy/rework1.test.mjs deploy/d2.test.mjs deploy/renewal.test.mjs deploy/d2-rework1.test.mjs deploy/d2-rework1-docs.test.mjs deploy/d2-rework2.test.mjs` 也可，测试 bootstrap 自行清理继承的 PASEO_*/TERMINAL_CHAT_*/CLAUDE_*；候选校验用从 `4abf9f6` 生成并随工具审核的 candidate-manifest.json（可通过 `deploy/regen-candidate-manifest.mjs` 复现），不依赖当前目录或 GIT_DIR。测试默认在 D:/CCSwitch/tmp/m6-d1 下建临时根。可通过 `M6_D1_TEST_SCRATCH` 指定本次专用的绝对 scratch 路径，runner 检查同一路径。临时根带归属标记，finally/t.after 清理全部合成私钥；删除前核实 realpath、固定父目录和随机归属标记。runner 还核结束后无新增残留根、已跟踪的旧 synthetic-evidence 未改变。默认不会覆盖任何仓库证据文件。

D2 返工2补做“用过之后回退”：完整副本 daemon、3个正式 provider 的 fake 对话、后台通知、实际 PTY 中断及归档，再由工具自己停 coordinator；回退后旧 ACP 新建 fake 验证发送/接收/停止。另在真实 coordinator 日志距5MB阈值2字节时触发停止轮换，工具保持严格拒绝，再用新的显式 rollback 预览和 review hash 恢复。没有扩大日志轮换/裁剪白名单。手册已说明拒绝时两种方式暂不可用、如何重新预览，以及完整回退开始后 rollback-tls 不能恢复 applied；隐藏终端 /mcp 未验证，以 verify -Online 和实际调用为准。证据见 artifacts/m6-d2/rework2/。

## 插件第一期：迁移、更新、回退和维护处置

本节只讲插件第一期（`operation` 为 `migrate-plugin` 或 `update-plugin`）的操作。入口仍是 `deploy/terminal-chat-deploy.ps1`；spec 里带 `operation` 字段时，`deploy/terminal-chat-deploy.mjs:34` 会把它交给 `runMigrationPhase`，`-Phase` 只接受 `preflight`、`preview`、`apply`、`verify`、`rollback`（`deploy/plugin-migration-wiring.mjs:151`）。除 `pluginPath` 必须是仓库内相对正斜杠路径（`deploy/plugin-migration.mjs:39`）外，其余文件系统路径都要在 spec 里写绝对路径（`deploy/plugin-migration.mjs:22-43`）。

### 前提和迁移顺序

插件加载要求的 Paseo 版本以 `stage/terminal-chat/paseo-plugin.json` 的 `requirements.paseo` 为准，本文不抄范围原文。插件加载只设最低版本要求；迁移、回退只在审核登记过的 Paseo 上做：本机 Paseo 的两个摘要要和 `deploy/reviewed-paseo/<版本>.json` 中某一份登记对上（查询接口 `deploy/reviewed-paseo.mjs`），对不上就拒绝。

迁移固定按 preflight → preview → 审阅 → apply → verify 走，每一步用同一个 spec。`-Phase apply` 不带 `-Apply` 时只做预览（`deploy/plugin-migration-wiring.mjs:154`）。apply 必须带 `-Apply` 和本轮 `reviewHash`；缺 hash 或不是 64 位小写十六进制时先报 `MIGRATION_REVIEW_HASH_REQUIRED`（`deploy/plugin-migration-wiring.mjs:156-159`），格式合法但和最新预览不符时报 `STALE_MIGRATION_PREVIEW`（`deploy/plugin-migration.mjs:374,386`），已有事务且 hash 不符时报 `MIGRATION_REVIEW_MISMATCH`（`deploy/plugin-migration.mjs:307`）。preflight 有阻断项时，preview 报 `MIGRATION_PREFLIGHT_REQUIRED`（`deploy/plugin-migration.mjs:244`）。

手工乱序先跑 verify 会失败：没有已应用的迁移事务时 verify 报 `MIGRATION_NOT_APPLIED`（`deploy/plugin-migration.mjs:416`）。这不是坏了，按上面的顺序重来。

```powershell
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase preflight -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase preview -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
# 人工审阅 <绝对路径>\evidence\migration-preview.json，逐字复制本轮 reviewHash。
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase apply -Apply -ReviewHash '<preview.reviewHash>' -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase verify -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
```

`operation` 在 spec 里写 `migrate-plugin` 表示第一次从 r7b 迁移，写 `update-plugin` 表示后续换版本（`deploy/plugin-migration.mjs:14,30`）。

### Claude CLI

插件第一期锁定 Claude CLI 2.1.330。spec 的 `claudePath` 指向本机 CLI，`claudeMinVersion` 必须是三段版本号（`deploy/engine.mjs:74`）。CLI 自动升级以后，先重跑锚点核对，退出码 0 才准部署；不过就停下，等适配：

```powershell
node '<绝对路径>\runs\cli-probe-2.1.330\verify-anchors.mjs'
```

这条命令读同目录的 `anchors.json`，逐条比对安装的 2.1.330 CLI 字节偏移，失败时退出 1（`runs\cli-probe-2.1.330\verify-anchors.mjs:31`；命令来源 `R0-核对.md:5-6`、`R0-任务单.md:63`）。不要拿旧版本的锚点核对结果当新版本通过。

### Paseo CLI 受审描述

`reviewedCli` 不是 Claude CLI，而是受审 Paseo CLI 的描述：每个受审版本一份，放在 `deploy/reviewed-paseo/<版本>.json` 的 `cli` 字段（0.16.2 那份由 `artifacts/m6/integrated-ebb9/reviewed-cli.json` 原样转入）。部署时 `deploy/engine.mjs` 的 `cliCheck` 先按本机 Paseo 的两个摘要查到对应登记（查不到报 `REVIEWED_HOST_UNKNOWN`），再用那份的 `cli` 核 Paseo CLI：`admissionPin.cliVersion` 要等于登记的版本，形状或版本不对报 `CLI_PIN_INVALID`，本机 observer/adapter 哈希变了报 `CLI_PIN_LOCAL_CHANGED`；`CLI_PIN_REVIEW_CHANGED` 比较的是 spec 给的 `reviewedCli` 和登记里的 `cli`，不是本机安装的 Claude CLI。Paseo 升级后，先用 `node deploy/review-paseo-version.mjs` 生成新版本登记、审过再提交，不能改 spec 绕过。

### 迁移前的维护处置

preflight 会在子进程里重新分类维护数据（`deploy/plugin-migration.mjs:125-129`，`deploy/plugin-migration-classify-child.mjs:1-6`）。只要有一条的 `disposition` 不是 `record-only`，preflight 就报 `MAINTENANCE_DATA_BLOCKING`，`detail` 里带各类计数（`deploy/plugin-migration.mjs:128`；`deploy/maintenance/index.mjs:24-25`）。

`deploy/maintenance/dispose.mjs:21-22` 的 `actionOrder` 会依次处理下面 8 类。核实通过才清理；核实不通过或分类为 `user` 的仍留在 `untouched`，交人工：

| dispose 会核实后清理的类 | 处理条件 |
|---|---|
| `RUN_NOT_ENDED` | 确认 run 进程已退出（`confirmedGone=true`）时结束 run 并清指针；确认不了时归 `block`，不清理（`deploy/maintenance/registry-classes.mjs:273-291`） |
| `STALE_INTENT_CONFLICT` | 核实冲突后删除过期 intent（`deploy/maintenance/aux-classes.mjs:196-205`） |
| `ORPHAN_DELIVERY_LEDGER` | 核实账本无主且可结清后删除；`OWNER_MISSING` 等 `user` 情形留人工（`deploy/maintenance/aux-classes.mjs:166-176,470,511`） |
| `ATTACHMENT_RETIRED_UNVERIFIED` | 宿主已归档且记录匹配时，把保留行标成 `verified`（`deploy/maintenance/aux-classes.mjs:177-193`；`deploy/maintenance/dispose.mjs:284-305`） |
| `MCP_CONTROL_UNAVAILABLE_NOTICE` | 清掉 `mcp-control-unavailable` notice 或 `mcpAvailability`（`deploy/maintenance/aux-classes.mjs:206-224`） |
| `CLEAR_RECEIPT_RESIDUE` | 删除已完成的 clear 收据（`deploy/maintenance/dispose.mjs:230-235`） |
| `UNPROVEN_BINDINGS` | 清掉 `bindings.json` 的 `unprovenBindings`/`preRebuildFiles`（`deploy/maintenance/dispose.mjs:322-332`） |
| `CORRUPT_BINDINGS_EVIDENCE` | 清掉 `bindings.json.corrupt-*` 留证；不可读的 `user` 情形留人工（`deploy/maintenance/aux-classes.mjs:155-164`） |

下面这些 disposition 不是 `record-only`，也不在 `actionOrder` 里，dispose 不会自动清理，需要人工处理：

| 会阻断、需要人工处理的类 | 依据 |
|---|---|
| `MANAGED_RUNNING` | `block`，活动中的 managed 会话（`deploy/maintenance/registry-classes.mjs:197-214`） |
| `MANAGED_START_FAILED` | `archive-then-retry`（`deploy/maintenance/registry-classes.mjs:216-233`） |
| `MANAGED_RECOVERY_MISSING` | `user`（`deploy/maintenance/registry-classes.mjs:235-252`） |
| `MANAGED_OTHER_STATE` | `user`（`deploy/maintenance/registry-classes.mjs:254-271`） |
| `RUN_NOT_ENDED` | 确认不了 run 进程已退出时归 `block`，不清理（`deploy/maintenance/registry-classes.mjs:273-291`） |
| `RUN_REGISTRATION_MISSING` | `user`（`deploy/maintenance/registry-classes.mjs:293-309`） |
| `ORPHAN_AGENT` | `user`（`deploy/maintenance/registry-classes.mjs:331-346`） |
| `ARCHIVED_WHILE_STARTING` | `user`（`deploy/maintenance/registry-classes.mjs:348-367`） |
| `REPLAY_UNVERIFIED` | `block`（`deploy/maintenance/registry-classes.mjs:369-386`） |
| `LEGACY_TAKEOVER_PENDING` | `block`（`deploy/maintenance/registry-classes.mjs:388-402`） |
| `PROJECTION_OTHER` | `user`（`deploy/maintenance/registry-classes.mjs:404-414`） |
| `DELIVERY_UNSETTLED` | `block`（`deploy/maintenance/aux-classes.mjs:226-244`） |

`OLD_EPOCH_NOT_ENDED` 是 `record-only`，不阻断，也不在 dispose 的 `actionOrder` 里。

维护处置目前没有命令行入口。`deploy/maintenance/dispose.mjs` 导出 `disposePreview({registry, agentsRoot})`（`:392`）先重新分类并给出 `reviewHash`；`disposeApply({registry, agentsRoot, reviewHash, backupDir, journalFile})`（`:602`）按这个 hash 执行；另有只读的 `disposePlanFor({registry, agentsRoot, classification})`（`:397`），只给测试用，日常处置不要拿它代替 `disposePreview`。`registry` 和 `agentsRoot` 必须是绝对路径（`:393`）；`backupDir`、`journalFile` 也必须是绝对路径，且不能放在前两个目录里面（`:402-406`）。apply 会重新分类，hash 不符报 `DISPOSE_REVIEW_HASH_MISMATCH`（`:509,561,611`）；数据在预览后变了报 `DISPOSE_STATE_DRIFT`（`:465,468,522,541,598`）；没有结束的 run 进程其实还活着报 `DISPOSE_RUN_PROCESS_ALIVE`（`:523`）；同一 `journalFile` 换了 hash 报 `DISPOSE_JOURNAL_CONFLICT`（`:557,607`）。

上线前要补一个命令行入口；补之前由主会话按 `tests/m6/plugin-p1-ds-dispose.test.mjs` 的用法代为执行。不要自己写临时的 PowerShell 调这些函数，避免绕过参数校验和 journal。

### 更新（update-plugin）

更新用同一个入口和同一组阶段：spec 的 `operation` 改为 `update-plugin`，`commit` 写新版本的 40 位提交 SHA，`remote` 写插件 git 源（`deploy/plugin-migration.mjs:37-38`）。preflight 要求现网插件是 git 安装且 remote 与 spec 一致（`:141`）；已经在目标提交时以 `PLUGIN_ALREADY_AT_COMMIT` 阻断（`:142`）。更新的步骤是 12 步，含 `update-git-plugin`（`deploy/plugin-migration-rollback-contract.mjs:14-19`）。

换版本成功以后，回退不支持：只要正向事务里 `update-git-plugin` 已留下计划，回退预览就报 `ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED`（`deploy/plugin-migration-rollback-contract.mjs:123`）。要回退只能在 `update-git-plugin` 还没执行前做。

### 回退

回退只能回到现网 r7b，或回到 update 还没换版本时的状态（`MG4-划分.md` 第一节第 4 条）。迁移后的回退会把目录插件装回 `liveDirectoryPlugin`、恢复 config、runtime、settings、投影和维护标记（`deploy/plugin-migration-rollback-contract.mjs:26-48`）；update 已经执行 `update-git-plugin` 的不支持。

先预览，再执行；预览默认不改现网配置与状态，只写 `evidence/migration-rollback-preview.json` 并短暂持/放 `evidence/migration.lock`（`deploy/plugin-migration-rollback.mjs:261-271`）：

```powershell
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase rollback -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
# 人工审阅 <绝对路径>\evidence\migration-rollback-preview.json，逐字复制本轮 reviewHash。
& '<本工作树>\deploy\terminal-chat-deploy.ps1' -Phase rollback -Apply -ReviewHash '<rollback-preview.reviewHash>' -Spec '<绝对路径>\spec.json' -Node 'C:\Program Files\nodejs\node.exe'
```

预览把阻断项写进 `blockers`；有阻断时退出 1，执行时再报 `ROLLBACK_PREVIEW_BLOCKED`（`deploy/plugin-migration-rollback.mjs:283-289`）。常见阻断码：`ROLLBACK_GATE_BLOCKED`（registry 不干净或有活动记录）、`MAINTENANCE_DATA_BLOCKING`、`ROLLBACK_ARTIFACT_INVALID`（回退工件哈希不符）、`ROLLBACK_DIRECTORY_PLUGIN_MISSING`（目录插件不在 `liveDirectoryPlugin`）（`:240-247`）。正向事务不存在报 `ROLLBACK_NO_TRANSACTION`（`:145`）；正向事务字节变了报 `ROLLBACK_TRANSACTION_CHANGED`（`:276`）；预览和当前事务对不上报 `STALE_ROLLBACK_PREVIEW`（`:280,289`）；journal 的 hash 不是本轮预览值报 `MIGRATION_ROLLBACK_REVIEW_MISMATCH`（`:275`）。

中断以后按同一命令、同一 `reviewHash` 重跑 `-Phase rollback -Apply`；`evidence/migration-rollback.json` 里已 `done` 的动作会跳过，从 `applying` 或 `pending` 的动作续跑（`deploy/plugin-migration-rollback.mjs:337-366,384-389`）。已经 `rolled-back` 的 journal 会直接返回，不重复执行（`:344-346`）。不要手改 journal，也不要换新的 hash 续跑。

### 退出码和 reviewHash

`terminal-chat-deploy.ps1` 直接返回 `terminal-chat-deploy.mjs` 的退出码（`deploy/terminal-chat-deploy.ps1:21-22`）：

- 0：该阶段完成（`deploy/terminal-chat-deploy.mjs:35`）。
- 1：该阶段返回 `ok:false`，例如 preflight 有阻断项、rollback 预览有阻断项（`deploy/terminal-chat-deploy.mjs:36`）。
- 2：命令或操作失败，例如参数不合法、apply/verify 被拒绝、回退不支持（`deploy/terminal-chat-deploy.mjs:37-43`）。

`reviewHash` 必须逐字复制本轮预览输出的值；不要复用上一轮、不要自己拼。apply 中断后先看 `evidence/migration-transaction.json`：状态是 `interrupted` 时可以用同一 hash 续跑；状态是 `failed` 时再 apply 会报 `MIGRATION_FAILED_NEEDS_ROLLBACK`（`deploy/plugin-migration.mjs:308`），这时按回退处理，不要盲重试 apply。

### 彩排

正式操作前先在隔离环境里彩排，入口和接口见 `deploy/plugin-p1-e2e/README.md`。迁移和更新用 `node deploy/plugin-p1-e2e/e2e2-run.mjs`，回退用 `node deploy/plugin-p1-e2e/e2e3-run.mjs`，都在 Node 24 下、按 README 的正式起点和参数跑。彩排会起真实 Paseo 进程；现网有人在用时不准跑。彩排只在 `D:\CCSwitch\tmp\e2e2-<uuid>`、`D:\CCSwitch\tmp\e2e3-<uuid>` 这类隔离根里进行，不要指向现网 home、`.paseo` 或 `terminal-chat-state`。

### 命令约定

上面的命令都在 PowerShell 里执行；`<本工作树>`、`<绝对路径>`、`<preview.reviewHash>`、`<rollback-preview.reviewHash>` 是占位符，按本轮实际路径和输出替换。spec 里除 `pluginPath`（仓库内相对正斜杠路径，`deploy/plugin-migration.mjs:39`）外，文件系统路径都写绝对路径，不写相对路径；不要把 token、密钥、私钥或账户口令写进 spec、命令或日志。
