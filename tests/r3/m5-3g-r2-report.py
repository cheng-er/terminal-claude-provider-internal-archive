from pathlib import Path
import json
root=Path(__file__).resolve().parents[2];logs=root/'logs'
audit=json.loads((logs/'m5-3g-r2-final-audit.json').read_text(encoding='utf-8-sig'));proof=json.loads((logs/'m5-3g-r2-final-proof.json').read_text(encoding='utf-8-sig'));assert audit['treeHash']==proof['treeHash'];assert proof['health']['remainingOwnedCount']==proof['health']['listenerCount']==0
refresh=proof['rollbackRefresh'];A=refresh['before']['source']['sessionId'];B=refresh['after']['source']['sessionId']
text=f'''
## 返工 2

本节是最终状态，替代前文受影响的哈希、验证计数与 cwd 处理说明；第 7 节已直接更新。开工核对：265 文件，`0ef3294ec9dd377fc969aeb08616d6352dd5f5f259457a89b42a3195a5354e22`，与任务起点一致。复验报告 PASS_WITH_NOTES 的 I-1/I-2/N-1 已关闭，本轮保留其作用范围、双佐证、退出/重启、提示和回滚阻断行为。未部署、未读写 D:/Obsidian、线上代码/状态或用户级配置；review/probe 只读。vendor 未同步，仅执行已批准的 M7 缺源拒绝路径（预期 42、不写文件）。

### cwd 用法梳理

全量非 vendor 索引保存为 `logs/m5-3g-r2-cwd-inventory.txt`。下表按最终文件行号记录用途和处理。

| 文件:行号 | cwd 用途 | 处理 |
| --- | --- | --- |
| hook/register.mjs:15、:41、:44-48、:84 | 同 run 身份、登记与 hook 当前目录 | 删除原 :27 的 cwd 拒绝条件；run/agent/ACP/workspace 校验保留。cwd 是本 run 启动目录，hookCwd 是最新有效 hook 目录；所有有效 SessionStart/UPS/SessionEnd 更新 hookCwd，重复 UPS 也持久化目录变化。拒绝的外来/迟到身份不更新登记。 |
| managed-launcher.mjs:9；launch-spec.mjs:9-14 | LaunchSpec 启动 cwd、进程工作目录 | job.cwd 仍用于 spawn；新增进程 env TERMINAL_CHAT_LAUNCH_CWD=job.cwd。LaunchSpec schema、argv、--resume 参数不变。 |
| hook/register.mjs:15-27 | 新 run 启动目录来源 | 已有同 run 新格式登记不改 cwd。首次优先 launcher env，其次核对 run/agent/ACP/terminalWorkspace 的 launch/<run>.json，再取身份匹配的 managed 记录；均无来源时取首条 SessionStart 的 cwd。传统终端取该 run 第一条登记 cwd；新 run 重新取首条。 |
| takeover.mjs:24-29、:55、:106、:192、:208、:246、:372、:377、:454 | source/target/restored 启动身份、登记核对、可见启动参数 | source、target、restoredSource、程序与绝对路径比较保留。登记比较使用 sameRegistrationCwd：仅旧记录没有 hookCwd 时跳过登记 cwd 等值，仍要求绝对路径格式；新格式严格比较登记启动 cwd。hookCwd 的值不比较。 |
| takeover-worker.mjs:21、:27、:63、:116、:128、:145、:149、:229、:232、:248 | managed 来源、Paseo agent 项目、跟随/退出/收尾/副作用归属、启动 | managed/agent/LaunchSpec 的启动目录核对不变。四处 reg/r.cwd 比较改用上述旧格式兼容函数；terminal/run/agent/ACP/UUID/workspace 等核对保留。 |
| managed-owner.mjs:95、:98-99、:155 | managed 初始 cwd、项目显示名与终端启动 | 来自 agent 项目配置，保持启动目录，不取 hookCwd；无需修改。隐藏投递/stop 身份没有 hook cwd 比较，本轮修复 register 后恢复其正常登记输入。 |
| coordinator.mjs:134 | 传统只读对话 cwd 与默认标题 basename(cwd) | 格式和创建逻辑不变，继续取 reg.cwd 启动目录，不取 hookCwd；同 run cd 不改变显示。 |
| managed-bridge.mjs:8-13、:60 | ACP 意图 cwd、只读查看终端 cwd/标题 | 意图由 ACP 输入、查看器由 b.cwd 和 b.title 创建；保持不变。 |
| bridge.mjs:228；commands.mjs:99、:120 | 项目命令发现目录 | 继续取 reg.cwd 项目启动目录，不引入 hookCwd。 |
| plugin/server/registry.mjs:2、:9 | 登记必填项与绝对路径格式 | cwd 仍必填；hookCwd 是可选附加字段，老记录照常通过。 |

### 处理、兼容与设计取舍

1. **根因已复现**：原逻辑把动态 hook cwd 同时当成身份和启动目录。新增红测共 12 项，5 项拒绝路径通过、7 项正向失败；分别覆盖 cd 后 UPS/SessionEnd 丢失、换 UUID 的失败、启动来源、传统目录及旧登记身份报错。最终 12/12 通过。
2. **两个目录**：新登记 `<terminalId>.json` 与 `runs/<runId>.json` 的 cwd 在同 run 内固定，hookCwd 仅记录当前目录。所有启动、接管、恢复、查看器仍用启动目录，未把 hookCwd 放入任何身份等值或拒绝条件。它的“字段是否存在”只用于辨识旧登记格式，字段值完全不影响身份。传统 clear 同 run 保持启动目录，resume/进程退出等按原规则建新 run，并使用新 run 首条目录；只读标题格式未改。
3. **旧数据选择读时兼容**：没有 hookCwd 的登记可能已被旧代码覆盖为子目录，因此不再要求它等于 source.cwd；使用 managed/takeover 中的启动来源，保留其他身份与路径格式检查。不会因目录变化丢弃 hook，不对现有记录批量改写。首个有效 hook 若能从 env/LaunchSpec/匹配 managed 确定原启动目录，会自然保存正确 cwd 与最新 hookCwd。单测在没有新 hook 的状态直接注入旧 cwd 覆盖，跟随和 inspect 均通过；另逐项证明 run、agent、ACP、workspace、session 不符仍拒绝。新格式启动 cwd 被篡改仍受原严格比较保护（原 R-A cwd 身份负测继续通过）。
4. **fake cd**：新增普通 prompt `FAKE_BASH_CD <相对目录>`，模拟一条 Bash cd 工具记录，更新 fake 的 hook 当前目录，后续 register hook 写子目录；不运行真 Bash/Claude/API。默认懒创建 transcript 不变。日志记录 bash-cd 的 from/to 与后续 hook cwd。隐藏新场景验证 cd 后消息投递、UPS、SessionEnd、显式 restart、effort 改为 low 后的重启和消息送达，所有恢复 job.cwd 都是启动目录、UUID 保留。
5. **接管与传统**：原七个换会话原生场景全部叠加 cd，包含 SessionEnd/SessionStart 窗口、回选佐证、无增长直接退出、未确认回退、日志去重；首场景还在退出前删 hookCwd、把登记 cwd 覆盖为子目录，验证旧格式可继续跟随并收尾。传统路径以复验方 legacy-reselect.mjs 原样副本对线上和 stage 各跑 16 步，归一化随机 run ID 后逐项一致；新增 cwd/查看器标题单测，真实 bridge（mock SDK）叠加 cd 的回选 prompt 投影也通过。
6. **N-a 工作量与证据**：第 7 节明确按曾换会话的对话数 n，需 n 轮正常接管→退出→隐藏恢复，约 3n 次人工操作、额外 n 个可见和 n 个隐藏启动。实际原生样本在第一轮 source=`{A}`、currentVisible/restoredSource 为另一 UUID 后，再走一轮不换会话的正常闭环，source/currentVisible/restoredSource 都变为 `{B}`；operation 变化，previousOperation 保留旧 ID。证据是 `session-scenes.json.rollbackRefresh`。将两份真实记录复制为独立只读 preflight fixture：before 阻断、after 放行，字节和 mtime 不变；完整输出为 `rollback-refresh.json`。没有手改这三个字段凑通过。
7. **preflight**：没有修改其代码，也没有让 cwd/hookCwd 参与回滚阻断；原 pending/未收尾/UUID 不一致阻断保留，正反 fixture 由 A 继续覆盖。本轮附加 N-a 的真实前后记录正反证据，不引入新的状态清理或自动修复工具。

### 最终验证

目录 `m5/tests/r3`；日志均为 `m5/logs/m5-3g-r2-*`。每份最终 runner 日志首行记录最终 treeHash/cwd、末行记录 exit 与 codeChanged=false。A 的实际日志名为 exploratory-A：在该次全量之后没有改代码，最终汇总重新比对哈希一致，作为最终 A 证据；没有为了改日志名重复运行。原生脚本以 checks/完成断言计数，不把 TAP -1 当通过。

| 验证 / 日志后缀 | 退出码 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| A 全量，含返工 1 和新增 12 项 / exploratory-A.log | 0 | 507 | 0 | 0 |
| B 原命令 / final-B.log | 0 | 77 | 0 | 0 |
| 规则比对 / final-rules.log | 0 | 10 | 0 | 0 |
| cwd 定向（已计入 A）/ final-cwd.log | 0 | 12 | 0 | 0 |
| 传统 cd + 回选后的真实 bridge prompt / final-legacy-prompt.log | 0 | 1 | 0 | 0 |
| 复验 legacy 脚本线上/stage / final-legacy-online.log、final-legacy-stage.log | 0 / 0 | 2 组一致 | 0 | 0 |
| 返工 1 退出/重启复现副本 / final-review-repro.log | 0 | 2 | 0 | 0 |
| 隐藏 cd 投递、显式重启、改选项重启 / final-cwd-scenes.log | 0 | 3 | 0 | 0 |
| 换会话七场景叠加 cd / final-sessions.log | 0 | 7 | 0 | 0 |
| N-a 正常再接管与三个字段刷新 / 同上 rollbackRefresh | 0 | 1 | 0 | 0 |
| N-a 真实前后记录的只读 preflight / final-rollback-refresh.log | 0 | 2（safe=false/true） | 0 | 0 |
| 提示交接 / final-notices.log | 0 | 5 | 0 | 0 |
| 接管九场景 / final-takeover.log | 0 | 9 | 0 | 0 |
| exitdraft / final-exitdraft.log | 0 | 1 | 0 | 0 |
| native-recovery / final-native-recovery.log | 0 | 1 | 0 | 0 |
| 可见超时 / final-visible-timeout.log | 0 | 1 | 0 | 0 |
| 相对线上变化模块语法 / syntax.log | 0 | 11 | 0 | 0 |
| 总汇 / proof.log、final-proof.json | 0 | 全部证据断言 | 0 | 0 |
| 清理及健康 / cleanup.log、health.log | 0 | 监听 0，自起残留 0 | 0 | 0 |

开发期 cwd-red 的 5/12、cwd-targeted 的 175/176 保留，不混入最终通过数。后者是旧格式兼容函数起初只校验非空，使一个 cwd='foreign' 的非法路径负测被接受；收紧为必须绝对路径后，152 项定向和最终 A 全量均通过，未删除或放宽原断言。本轮 B 首次通过，没有重现复验说明中先前中间版本的 digest 差异。

### 最终清单、差异和边界

最终 **265 文件，treeHash `{audit['treeHash']}`**。逐文件清单更新为 `logs/m5-3g-final-code-sha256.json`；本轮 audit、diff、proof 分别是 `logs/m5-3g-r2-final-audit.json`、`logs/m5-3g-r2-final-diff.patch`、`logs/m5-3g-r2-final-proof.json`。

相对返工 1 起点只修改 4 文件：hook/register.mjs、managed-launcher.mjs、takeover.mjs、takeover-worker.mjs；新增/删除 0。相对线上 85bbeed4，仍新增 managed-notice.mjs，修改原返工 1 的 9 文件及本轮新增修改的 managed-launcher.mjs，共 10 个修改、1 个新增；删除 0。vendor 逐文件字节不变，线上仍 264 文件、`85bbeed4d8eba92532579176ae33bd6977da034f96e828d0ebae2461c3fc4e57`，无生产或用户配置变更。

最终 diff 核对：返工 1 候选范围、UUID 选择、clear/resume reason、双佐证、退出回执、日志去重、持久通知与 ack 均未改；只调整 hook 的目录来源和登记目录兼容比较。source/target/LaunchSpec 启动目录仍严格比较；hookCwd 不输入标题、启动、恢复或身份值。隔离证据 isolation.json/daemon.ndjson 为 Paseo 0.15.2、12 个内置 provider 禁用、plugins/usage 关闭、禁止事件 0。收尾按本 job 运行时路径和 PID/CreationDate 核验；6960/18460 无监听，自起进程 0。父会话派单等待进程另列 externalTaskCallers，没有终止。

### 已知风险与真 Claude 确认项

- **必须真 Claude 确认：Bash cd 前后 hook 输入 cwd 是否变化、何时变化、SessionStart/UPS/SessionEnd 的实际取值。** 本轮按会变化设计，只用 fake 验证，没有启动真 Claude、读取凭证或调用模型 API。
- 原有真 CLI 待确认项仍保留：clear/resume/退出 reason、source 字段、回选后无写入直接退出的 hook 时序、懒 transcript 与文件 identity。迟到 resume/SessionEnd 或其他写入者恰逢证据窗口的残余风险未消除。
- 旧记录没有独立格式版本，用 hookCwd 字段是否存在辨识旧语义；只允许旧登记 cwd 不等于来源，其他身份与绝对路径格式仍核对，不能把此兼容用于忽略 managed/source/LaunchSpec 的启动目录冲突。旧数据完整性不明时继续保守处理。
- 回滚旧代码会恢复该版本原有的 cwd 行为；新字段不等于旧代码也获得修复。第 7 节的逐对话再接管工作量和 preflight 证据只证明回滚前 UUID 状态整齐，不代替生产进程/数据核验。未实施生产部署、生产回滚或真 Claude 验收。

结论：DONE_WITH_CONCERNS。需要主会话：独立复验最终清单与 cwd/N-a 证据，决定上线；真 Claude 验证需另行授权。生成时间：{proof['at']}。
'''
p=root/'M5-3g-实施报告.md';s=p.read_text(encoding='utf-8');assert '\n## 返工 2\n' not in s;p.write_text(s+text,encoding='utf-8');print(audit['treeHash'])
