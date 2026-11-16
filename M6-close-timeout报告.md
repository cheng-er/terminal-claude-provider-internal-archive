# M6 close-timeout 解除阶段报告

基线：`m6-release-1115-hotfix1` / `7612168`。仅本地修改和隔离验证；未正式切换，未对真实路径运行任何部署阶段，未启动、停止或连接真实 Paseo/Claude/coordinator/daemon，未探测禁用端口。

## 实现与等价依据

- 新增 `resolve-close-timeout`：默认仅写 evidence/resolve-close-timeout-preview.json；执行须 `-Apply -ReviewHash`，重新计算所有输入与原始字节哈希。预览列出会话、标题、agent、归档时间、前后状态，不输出 token/env。
- 只接受 registry/managed 下文件名严格匹配 acpSessionId 的 close-timeout；JSON、agent 存储身份及 archivedAt 必须有效。拒绝存活的 Paseo、任意 claudePath 进程、身份不全的 coordinator、不匹配的锁及排除 PID 的绕过。
- 并发策略：复用 stopCoordinator 的精确进程身份与 stop-request 正常退出能力，再取得产品 coordinator 使用的同一 coordinator.lock；每次写入前校验锁、进程、registry 和 agent 字节哈希。无 kill 路径。停止导致的 registry 变化仅接受既有 registryAfterStop 白名单。
- 写入 archived、nativeArchived=true、terminalAt、lastActivation（存在 intent 时），清 notice/error/stopFailure/recoveryStart；pending recoveryRestart 变 failed；归档关联 bindings、清本 run 的 interactions/notifications，并把 intent 移至 intents-done。所有受影响文件以原始字节存入本轮 backup/objects，逐项事务日志先落盘再写目标。
- 已部署产品依据（只读）：`D:/CCSwitch/RemoteAgent/terminal-chat/managed-owner.mjs:227` 在终端不存在时写 archived；`:62` 的 finalize 写 nativeArchived/terminalAt/lastActivation 并清交互、归档 binding；`:76` 的无终端恢复分支清 notice/error；`:30`、`:31` 分别移动 intent、归档 binding。候选对应 `stage/terminal-chat/managed-owner.mjs:350`、`:144`、`:160`、`:78`、`:79`。没有新增产品状态。
- 新增独立 `rollback-close-timeout`：默认预览，审阅哈希后恢复本轮原字节；拒绝覆盖后续改动，支持多次写同文件的逆序恢复和中断恢复。恢复 close-timeout 后原门禁重新阻塞。
- 解除和正式部署各用独立 spec/backup/evidence，保持现有部署 fresh-backup 判断。既有 preflight/apply/rollback 判断和 stage 源码均未改。

## 测试与证据

- 先红：`node --test deploy/close-timeout.test.mjs`，退出 1；11 项、跳过 0、失败 11，原因均为新阶段函数尚不存在（red.log）。
- 后绿：最终定向测试 19/19，跳过 0，失败无（green-final.log）。覆盖条件 a–e、旧 reviewHash、归档证据变化、coordinator 身份及正常退出、锁竞争、process 排除绕过、写入中断、多记录、冲突拒绝和原字节恢复。
- 最终双运行时全量（严格串行；M6_TLS_SHORT_ROOT=1，清除继承 PASEO_*、TERMINAL_CHAT_*，harness 另清 CLAUDE_*、GIT_*）：
  - 系统 Node v26.13.0：`node deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-suite-system-final-1115`；退出 0，111/111，跳过 0，失败名：无。日志 suite-system-final.log。
  - 固定 Node v24.22.2：`D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-suite-node24-final-1115`；退出 0，111/111，跳过 0，失败名：无。日志 suite-node24-final.log。
  - 两轮 harness 均确认 scratchRootsCreatedAndNotCleaned=[]、trackedLegacyEvidenceUnchanged=true。汇总 verification-summary.json；进程退出码 suite-exits.json；清理审计 system-harness.json / node24-harness.json。首轮扩展前系统检查 103/103（suite-system.log），最终结果以上述 111/111 为准。
- 静态检查：改动 mjs 的 `node --check` 均退出 0；PowerShell 入口 AST 错误数 0。`git -c core.whitespace=cr-at-eol diff --check 7612168` 退出 0；`git diff --stat 7612168 -- stage` 为空；候选清单 307 项 Git blob 哈希全部匹配，失配 0。证据 static-checks.json / powershell-ast.json。提交后另检查 `git -c core.whitespace=cr-at-eol diff --check 7612168 HEAD` 和 `git diff --stat 7612168 HEAD -- stage`。
- 红灯预期失败名：resolve preview is read-only, apply clears gate, rollback restores exact bytes; resolve refuses bad JSON; resolve refuses filename mismatch; resolve refuses wrong state; resolve refuses outside managed; resolve refuses not archived; resolve refuses missing agent; resolve refuses live daemon-app-plugin; resolve refuses live bridge-launcher-claude; resolve refuses unverified lock and incomplete coordinator; changed bytes and stale reviewHash cannot apply。

## 真实数据副本演练

脚本：`artifacts/m6-close-timeout/real-copy-rehearsal.mjs`；日志 rehearsal.log。只读复制真实 install/state/settings/config 和真实已归档 agent 文件；仅模拟主对话结束，保留 close-timeout 原状态交给新阶段处理。所有阶段使用副本路径、桩 inventory/ports，不连接真实服务。

`resolve-preview → resolve-apply → preflight → preview → apply → verify` 全部成功，退出 0；preflight blockers=[]，verify installedFiles=307。副本根 `D:/CCSwitch/tmp/ct-rehearsal-1115b` 已由 finally 校验绝对路径后删除（COPY_ROOT_REMOVED true）。首次调用因 ToolRoot 使用相对路径被 EXPLICIT_PATH_REQUIRED_source 拒绝，副本同样清理；修正为绝对 ToolRoot 后通过，原失败日志保留供追溯。

## 审查与剩余事项

已审查 diff：无门禁豁免、静默降级、mock 成功或真实路径操作；新功能仅在 deploy，候选 manifest 307 项维持原样。回退对文件内容提供原字节恢复；清理交互后遗留空目录不影响产品状态或 gate。

本任务未再派子智能体。独立验收和真实切换由主会话安排；正式执行须用户完全退出 Paseo/Claude，审阅本轮预览，并保留解除轮次备份。若目标在预览后变化，重新预览；若执行中断，先审阅 rollback-close-timeout，勿直接重跑执行。

报告与证据不含真实凭据、私钥。部署轮次与解除轮次回退不得交叉执行。

## 关键位置与交接

- deploy/engine.mjs:534：进程、身份和锁核验；:549 包含原字节哈希的审阅计划。
- deploy/engine.mjs:566：解除事务、正常停止、同锁写入与备份；:603 独立受审回退。
- deploy/terminal-chat-deploy.mjs:7、:18；deploy/terminal-chat-deploy.ps1:2：阶段列表与映射。
- deploy/close-timeout.test.mjs:8：19 项回归；deploy/run-tests.mjs:15 接入全 suite。
- M6-切换手册.md:9：替代步骤、独立轮次及回退顺序。
- artifacts/m6-close-timeout/real-copy-rehearsal.mjs:1：真实副本演练与 finally 清理。

未决风险：没有已知本地实现阻塞；真实服务切换与真实模型验证未执行。需要主会话：独立验收本提交后，用户在场、完全退出 Paseo/Claude 时按手册审阅并执行正式轮次。

## 返工 1

基线 bbb616a；仅修 I1、M1。stage、既有 preflight/apply/rollback 门禁判断及 M2/M3 均未改。本轮未访问、修改真实 registry，也未对真实路径运行任何阶段；没有启动、停止或连接真实服务，没有再派子智能体或调用其他 AI。

### I1：代码约束回退顺序

`ctRollbackOrder` 采用 `registry/terminal-chat-runtime.json` 存在作为已迁移/仍需部署回退的信号，与 preflight 的 `MIGRATED_RUNTIME_ALREADY_EXISTS` 一致；也保守覆盖迁移 runtime 已写入而部署尚未完成的情况。撤销解除预览/执行入口在 recoverToolLock 或写入前拒绝；取得 registry 锁后再次检查。错误码 `CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED`，CLI 同时显示“先按部署轮次 rollback 回退”。部署回退正常移除该文件后，才允许重新预览并撤销解除。手册第 1 节同步说明。

失败测试先在 bbb616a 上记录：新加三项回归均红，退出 1，3 项、跳过 0、失败 3；失败名见 rework1/red.log。另用 Git 导出的 bbb616a engine 和隔离 fixture 实际复现：解除→部署→先撤销解除成功→部署 rollback 报 ROLLBACK_GATE_BLOCKED。复现测试退出 0，1/1，跳过 0，失败无；临时 engine 在 after 中删除，所有 fixture 根已清理（reproduce-baseline.test.mjs / reproduce-baseline.log）。

修复后定向 22/22，退出 0，跳过 0，失败无：覆盖部署后预览拒绝、使用部署前 reviewHash 执行也拒绝且记录字节不变，以及正确顺序“部署回退→重新预览撤销解除→原字节恢复”，最后原门禁重新阻塞。

### M1：错误定位

CT_RECORD_INVALID、关联 agent/intent/run 不合格及 CT_ROLLBACK_CONFLICT 使用结构化 file 字段标出 registry 相对文件名。CLI 仅输出 CT 错误的相对路径，拒绝绝对路径或点段；文本用 JSON 字符串转义，结构化 JSON 同时给出 file。不输出内容、环境或原始异常。测试包括 managed 损坏 JSON、无关 recovery-access/broken.json 的 NUL 数据，以及 CLI 确实携带相对路径且不含内容哨兵或绝对 registry 路径。

### 验证

双 Node 全 suite 严格串行，M6_TLS_SHORT_ROOT=1，清掉继承的 PASEO_*、TERMINAL_CHAT_*（harness 同时清 CLAUDE_*、GIT_*）：
- 系统 Node v26.13.0：`node deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-rework1-system-1115`，退出 0，114/114，跳过 0，失败名：无。
- 固定 Node v24.22.2：`D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-rework1-node24-1115`，退出 0，114/114，跳过 0，失败名：无。
- 两轮 harness 均为 scratchRootsCreatedAndNotCleaned=[]、trackedLegacyEvidenceUnchanged=true。完整日志、退出码和汇总均在 artifacts/m6-close-timeout/rework1/。
- 先红命令：`node --test --test-name-pattern="deployment rollback must|invalid registry errors|CLI reports safe" deploy/close-timeout.test.mjs`，退出 1；失败名：deployment rollback must precede close-timeout rollback in preview and apply; invalid registry errors identify only the relative file, including unrelated bad JSON; CLI reports safe relative file and deployment rollback guidance。
- 转绿命令：`node --test deploy/close-timeout.test.mjs`，退出 0，22/22，跳过 0，失败名：无。
- 反向原缺陷复现：`node --test artifacts/m6-close-timeout/rework1/reproduce-baseline.test.mjs`，退出 0，1/1，跳过 0，失败名：无（断言旧版错误顺序确实使部署回退被门禁拦截）。
静态检查：4 个改动/新增 mjs 的 node --check 均退出 0；入口 ps1 AST 错误数 0；提交前 `git -c core.whitespace=cr-at-eol diff --check bbb616a` 退出 0，`git diff --stat 735d6ad -- stage` 为空；307 项候选 Git blob 哈希全部匹配。证据 rework1/static-checks.json、rework1/powershell-ast.json；提交后继续以 bbb616a HEAD / 735d6ad HEAD 复核同一补丁。

### 按裁定保留的已知项

- M2：已知、不阻塞；Claude 进程清点仍按 exe===claudePath 识别，peer 硬链接启动路径未额外匹配，本次不改。
- M3：已知、不阻塞；损坏交互行保存在 backup 而非 interaction-corrupt、清理后空目录、intent 已在 intents-done 时不重写 lastActivation，这三处保持原样。
- review.md 所报真实 recovery-access/terminal-38d0e164-7d9f-4d86-91c0-b11dcd3bb96a.json 的坏 JSON 属真实数据事项，仍需主会话核实并裁定；本次只改善定位，不修复、不绕过 badJson 门禁。该事项不属于本次返工的代码修改范围。

返工关键位置：deploy/engine.mjs:549（相对文件名错误）、:550（迁移 runtime 判据）、:609/:618（入口和锁内双重检查）；deploy/terminal-chat-deploy.mjs:26/:27（明确提示与安全路径输出）；deploy/close-timeout.test.mjs:41/:54/:59（三项回归）；M6-切换手册.md:32（强制顺序）；返工证据 artifacts/m6-close-timeout/rework1/。

## 返工 2

基线 38093cd；修复复验 R1-I1 的 runtime 写入前中断窗口。仅改 deploy、手册、本报告和 rework2 证据；未读写长期记忆库、未访问真实 registry、未对真实路径运行阶段或连接服务，未派子智能体、未调用其他 AI。复验 R1-I2 等执行脚本事项不在本次范围。

### 判据与写入

解除预览把 deploymentBaseline 纳入 reviewHash，解除 apply 把同一基线持久化到本轮 transaction.json：version=1、install 全部文件的相对路径与原字节哈希所构成的树指纹、settings/config/oldRuntime/legacyManifest 的原字节 SHA-256（文件不存在记 null）、registry runtime 是否存在。没有保存目标内容或凭据。解除自身写入前也复核目标未漂移。

撤销解除预览与 apply 都要求该指纹与解除时完全一致，并保留 registry runtime 存在即拒绝的检查；取锁后及每个恢复写操作前再次检查，且最后一次目标检查位于进程核查之后、atomic 写入之前。任何目标变化、缺失/不支持的基线或无法安全读取目标，都以 CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED 拒绝，提示“先按部署轮次 rollback 回退”。目标读取异常保留为 cause，不吞掉失败或假装成功。既有部署回退完成、目标恢复原字节后，撤销解除恢复可用；原部署门禁不变。

旧解除 journal 缺少指纹时保守拒绝，不按当前安装状态倒推或补写基线。须使用新版本建立的新解除轮次，或保留旧证据交主会话单独审阅。无关但合法的 settings/config 等编辑也会触发字节差异拒绝；工具不会覆盖它们，也不会自动更新基线。手册第 1 节 :32 已同步说明。

### 先红后绿与覆盖

- 先红：注入部署 apply 第一个 code 写入后失败，journal 的 labels=[suspend-hooks,code]、status=interrupted，registry runtime 不存在；旧版撤销解除预览仍放行，回归测试报 Missing expected rejection。`node --test --test-name-pattern="interrupted deploy before runtime" deploy/close-timeout.test.mjs`，退出 1，1 项、失败 1、跳过 0；失败名 interrupted deploy before runtime must roll back before close-timeout rollback（rework2/red.log）。
- 修复后覆盖预览拒绝、以旧 reviewHash 执行也拒绝、managed 字节不变；随后正常回退部署，再撤销解除，验证恢复原字节。
- 初轮定向 `node --test deploy/close-timeout.test.mjs`，退出 0，34/34，跳过 0，失败无（green.log）。包含 install 修改/新增/删除，settings、config、oldRuntime、legacyManifest、runtime 各项变化；旧 journal 缺指纹；上一轮三项回归原样保留。
- 写入边界强化：锁内第二次 inventory 边界注入 config 漂移，补测先红，退出 1，1 项、失败 1、跳过 0，失败名 deployment target drift detected after taking registry lock prevents restoration（red-write-boundary.log）。把最终目标核查移到 inventory 之后、atomic 之前，重点两项退出 0，2/2，跳过 0，失败无（green-write-boundary.log）。

双 Node 全 suite 严格串行；M6_TLS_SHORT_ROOT=1，清除继承的 PASEO_*、TERMINAL_CHAT_*（harness 同时清 CLAUDE_*、GIT_*）：

- 系统 Node v26.13.0：`node deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-rework2-system-1115`，退出 0，126/126，跳过 0，失败名：无。
- 固定 Node v24.22.2：`D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe deploy/run-tests.mjs --evidence-root D:/CCSwitch/tmp/ct-rework2-node24-1115`，退出 0，126/126，跳过 0，失败名：无。
- 两轮均包含全部 34 项 close-timeout 回归，harness 均为 scratchRootsCreatedAndNotCleaned=[]、trackedLegacyEvidenceUnchanged=true。完整日志、实际进程退出码、计数与失败名汇总、清理审计保存在 artifacts/m6-close-timeout/rework2/（suite-*.log、suite-exits.json、verification-summary.json、*-harness.json）。
静态检查：两个改动 mjs 的 node --check 均退出 0；入口 ps1 AST 错误数 0。提交前 `git -c core.whitespace=cr-at-eol diff --check 38093cd` 退出 0；`git diff --stat 735d6ad -- stage` 为空；候选清单 307 项 Git blob 哈希全部匹配，失配 0。证据 rework2/static-checks.json、rework2/powershell-ast.json；提交后以 38093cd HEAD / 735d6ad HEAD 再核对同一补丁。

### 范围和已知项

M2、M3 仍按既有裁定保留为已知、不阻塞。本轮只补全撤销解除的顺序判据，不修改数据修复、实际切换或执行脚本，不处理真实数据。旧 journal 无基线及基线后发生的无关目标编辑须单独审阅，不提供绕过门禁的兼容降级。

返工 2 关键位置：deploy/engine.mjs:550（部署目标指纹）、:578/:586（审阅及 journal）、:621/:629/:631（预览/执行、锁内和写前检查）；deploy/close-timeout.test.mjs:70（首个代码文件写入中断）、:85（目标变化矩阵）、:96（旧 journal）、:100（锁内漂移）；M6-切换手册.md:32（新判据与旧 journal 处理）。
