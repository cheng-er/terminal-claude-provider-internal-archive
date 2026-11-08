import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..'),p=JSON.parse(fs.readFileSync(root+'/logs/m5-3f-r3-final-proof.json')),report=root+'/M5-3f-实施报告.md';
if(fs.readFileSync(report,'utf8').includes('\n## 返工 3'))throw Error('Rework 3 already appended');
const vendor=p.changed.filter(r=>r.path.startsWith('vendor/')).map(r=>'| '+r.path+' | '+r.sha256+' |').join('\n');
const text=`

## 返工 3：Paseo 0.15.2、提示收尾与回滚只读检查

结论：DONE_WITH_CONCERNS。N-1～N-3、部署收尾说明和只读检查已完成；仅修改 stage，未部署。返工 2 的恢复、强关范围、effect unknown、会话投影、卡片隔离及快速取消逻辑未改。

### 1. 起点与处理范围

- 开工先计算：263 文件，treeHash f3833c29641c43a83a2d53cc87ae80ce0231afe2f88cd8e66c1df69eea3fcc62，与任务要求一致；证据 logs/m5-3f-r3-before-code-sha256.json。
- N-1：使用完整路径 C:/Program Files/Paseo/Paseo.exe 和 ELECTRON_RUN_AS_NODE=1 运行 stage/vendor-sync.mjs；安装 ASAR、vendor 和隔离 daemon 都为 0.15.2。只读提取 652 文件到 probe/source-0.15.2；旧 probe/source 和 source-0.15.1 未写。proof 重新逐文件核验 source-0.15.1 的 651 份哈希未变。
- N-2：bridge 轮询不再单独显示 kind=forced-restart 的 notice；指定说明只保留在 /restart-terminal 最终回复。未动 owner 的关闭和重开逻辑。原生未知草稿恢复后，整个 assistant timeline 中该说明恰好 1 次。
- N-3：可见受管终端 /restart-terminal 遇到 close-timeout 时，轮询状态和最终回复均用普通中文提示，不再把该预期状态抛成 ACP System Error。文案：“终端没有按时退出。请到项目工作区的可操作终端确认 Claude 已退出，再发送 /restart-terminal 重试。当前终端仍保留。”取消和其他错误仍保留原处理；没有新增可见终端强关能力。
- 新增 tools/rollback-preflight.mjs：只读 registry 内 .json 文件，逐项输出 closeTimeout、unfinishedTakeover、badJson 以及身份、run、terminal 和原因。接管未收尾条件：非 done 且未 inPlaceRestored/hiddenRestartCompleted；pendingVisibleExit；recovery.mode=preparing-hidden-restart；hiddenRestartReady 未 completed；仍活动的可见 run。损坏 JSON 逐条收集，不使后面的记录漏查；不跟随符号路径。全零退出 0，有风险退出 1，参数/读取失败退出 2。仅导入 Node fs/path/url，不写文件、不调 Paseo、不修状态。

### 2. 0.15.1 → 0.15.2 差异表

| 范围 | 源码对比 | 对本桥接的影响 |
| --- | --- | --- |
| acp-agent 权限映射、权限响应、cancel | acp-agent.js 逐字节相同 | 无行为变更 |
| usage、compaction | claude/agent.js 逐字节相同 | 原生算法及元数据解析不变 |
| thinking 和下一轮生效提示 | agent.js、provider-notices.js 相同 | 校验、换算及文案不变 |
| task-state | task-state.js 相同 | 状态投影不变 |
| 模型清单与上下文容量 | model-manifest.js 相同 | SHA-256 abaf0d9e67e667c6133bec7c1897e43c38fd2a76599d317a14022f01f8350ca2 |
| daemon client | daemon-client.js 仅新增 12 行，index.js 相同 | 新增 listProjectSuggestions；原终端、fetchAgent、权限、cancel 接口不变 |
| server session | session.js 新增 31 行、删除 0 | 新 request 分派、导入和 handler；仅收到 project.suggestions.request 时调用 |
| 协议与生成校验器 | messages.js 增加 request/response 和可选能力位；metadata 增加一项，AOT 重新生成 | 完整 vendor 同步带入这 3 份产物；既有消息类型保持，新增接口无本桥接调用 |

差异证据：logs/m5-3f-r3-vendor-upstream.json/.patch（8 个相关文件）；logs/m5-3f-r3-protocol.json/.patch（3 份协议产物）。协议旧文件逐份证明与返工 2 清单哈希相同后，才采用 stage0 作为旧字节来源。AOT 的大段变化包含生成编号重排，未手工修改。新 project-suggestions.js 只定义函数，实际扫描发生在请求 handler；stage 的非 vendor 模块未调用 listProjectSuggestions 或 project.suggestions.request，所以不进入我们的启动、会话、审批和终端路径。

vendor 同步：10 个包、198 个 SDK 闭包文件、12,626,946 字节，VERSION.json 的 ${p.vendorFiles} 个文件哈希均复核通过。纯规则 agent 源哈希仍为 cd72f73891d71b20d596e7facd87cec4124aa2241838675b1874a622ee2d7660。只出现 Electron 的 DEP0180 警告，没有 sync 错误。

### 3. 可重复执行的升级步骤

现有脚本组合成 tests/r3/paseo-vendor-upgrade.mjs，不加新的运行时工具。先提取并核实目标版本，再同步、出相关源码差异、跑规则；版本错误、已有副本字节不同或任一步失败立即停止。源提取白名单为 server/client/ACP SDK/node-pty/xterm，不执行 provider。

在 m5/tests/r3 下执行：

\`\`\`powershell
node paseo-vendor-upgrade.mjs 0.15.1 0.15.2 m5-3f-r3-vendor
node m5-3f-r3-final.mjs
node m5-3f-r3-proof.mjs
\`\`\`

第一条内部准确使用 C:/Program Files/Paseo/Paseo.exe，Electron 子进程设置 ELECTRON_RUN_AS_NODE=1；不依赖 PATH。各步 stdout/stderr、参数、退出码写入指定前缀日志。以后小版本升级时换 from/to 和新日志前缀，保留旧源码副本；先核对起点、Paseo 实装版本，再执行提取/同步、人工审核差异，并把规则测试的 source 版本与 vendor 版本断言更新为该版本，维护升级精确清单后复跑 A/B、规则和本轮场景。升级脚本不会自动接受源差异或放宽测试。重复同步会更新 syncedAt，因而必须重新计算 treeHash、重跑最终验证，不能沿用旧哈希证据。

### 4. 最终验证

| 命令或场景（tests/r3 下） | 退出码 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- | --- |
| node m5-3f-r3-suite.mjs r3-final-A | 0 | 453 | 0 | 0 |
| 命令 B 原 13 文件，完整 argv 见 r3-final-B.log | 0 | 77 | 0 | 0 |
| node --test --test-reporter=tap m5-3-rules.test.mjs stage3a/vendor.test.mjs | 0 | 10 | 0 | 0 |
| r3-fixes 4 项（包含在 A；单独 red→green） | 0 | 4 | 0 | 0 |
| m5-3f-r3-exitdraft.mjs | 0 | 1 | 0 | 0 |
| m5-3f-r3-native-recovery.mjs | 0 | 1 | 0 | 0 |
| m5-3f-r3-takeover-scenes.mjs | 0 | 9 | 0 | 0 |
| m5-3f-r3-proof.mjs | 0 | 汇总与哈希断言 | 0 | 0 |

A/B 均 --test-concurrency=4；无删减旧测试。新增 4 项分别验证 forced notice 不轮询重放、可见超时不出 RPC error 且终端写入 0、检查脚本正 fixture、负 fixture。正 fixture 的三类计数均 0/exit 0；负 fixture 为 close-timeout 1、未收尾接管 5、坏 JSON 2/exit 1；运行前后递归比较文件内容及 mtime 完全一致。负例包括失败、pendingVisibleExit、preparing、ready 未完成、活动可见 run；恢复成功的 failed 墓碑允许通过。

exitdraft ${p.scenes[0].restartMs} ms 恢复，旧 run 仅多 1 个 CR、/exit 提交 1 次，未新增正文/Esc；native-recovery ${p.scenes[1].restartMs} ms 恢复，旧 run 新增按键 0。两者都一次 /restart-terminal，保持原 UUID 与 X ctx，X after recovery 提交恰好 1 次，之后再次 /take-over 成功。未知草稿强关说明 timeline 恰好 1 次，且只在最终回复。接管 9 项还覆盖图片前后、可见输入投影、审批撤销/到期、冻结消息、原 UUID 切回隐藏和 coordinator 换代；扩展 T7 仍一次重启、投递一次、再次接管成功。

三个本轮 agent 的 bridge 日志共 ${p.versionMatches} 条 vendor-version-match（vendor/daemon 都是 0.15.2），无 mismatch。隔离 12 个内建 provider 禁用，plugins/usage 关闭，禁止事件 0。原生截图 tests/r3/shots/m5-3f/r3-native-{failed,recovered,delivered,retakeover}.png；已查看 recovered，最终说明只有一次且“已就绪”直接可见。

首次 A 为 452/453，仅旧升级清单还期望 vendorChanges=11；0.15.2 实际新增了 4 个变化产物，精确清单和数量更新为 15 后完整重跑 453/453。保留 r3-final-A-old-upgrade-expectation.log。最终场景和收尾完成后，生成总 diff 时 Git 输出超过旧默认缓冲；只把测试审计脚本缓冲增至 32 MiB，单独重跑 diff 退出 0（r3-diff-default-buffer.log 保留原失败）。没有因这两次辅助失败改产品逻辑；所有最终验证日志均 codeChanged=false。

### 5. 最终哈希与写入范围

- 最终 **${p.files} 文件，treeHash ${p.treeHash}**。指定 logs/m5-3f-final-code-sha256.json 已更新；汇总 logs/m5-3f-r3-final-proof.json；审计 logs/m5-3f-r3-final-audit.json；完整差异 m5-3f-final-diff.patch。
- 相对起点：新增 tools/rollback-preflight.mjs，修改 bridge.mjs 和 9 份 vendor 文件，共新增 1、修改 10、删除 0。未修改 managed-owner、takeover/worker、LaunchSpec、exit-draft 等返工 2 核心逻辑。
- 相对线上：新增 10、修改 26、删除 0；25 份 .mjs 语法检查通过。线上仍 ${p.onlineHash}，代码/state 未写。用户级配置变化清单：**无**。
- vendor 本轮变更清单（全部经 vendor-sync）：

| 文件 | SHA-256 |
| --- | --- |
${vendor}

- 收尾 ${p.health.at}：6960/18460 监听 0，自起进程残留 0；按 PID/创建时间、home/registry/profile 和 coordinator token 验证后停止。证据 logs/m5-3f-r3-health.json、r3-cleanup.json。完整场景日志均以前缀 m5-3f-r3- 保存；调用既有启动/清理脚本产生的通用日志另复制为本轮前缀。

### 6. 部署步骤及 close-timeout 的具体收尾

本节替代上一节部署说明中的 0.15.1 和“人工收尾”表述；这里只给步骤，未操作线上。

1. 暂停新消息，等当前回合/审批结束。完整备份线上代码、registry（含 managed、intents、takeover*、delivery、runs、launch、bindings.json、损坏证据）、transcript 与附件。保留 ACP session ID、Claude UUID 和旧 PID/创建时间。
2. 整包部署本轮 stage 和 **0.15.2 vendor**。coordinator 和所有已有 bridge 都必须换代；确认旧 PID 已退出，检查新 PID/路径、部署文件哈希与本轮清单一致、bridge 日志 vendor-version-match。只拷文件、只重启 coordinator、只关浏览器页签都不构成 bridge 换代。
3. 看部署 runtime/进程的 TERMINAL_CHAT_REGISTRY 确认真实 registry；当前记录位置为 D:/CCSwitch/RemoteAgent/terminal-chat-state/terminal-chat-registry。读取 managed/<ACP-session>.json 的 state、agentId、acpSessionId、terminalId、runId、terminalVisible、terminalWorkspaceId/workspaceId、claudeSessionId、error、notice。交叉核对根 <terminalId>.json 与 runs/<runId>.json 的 managedAgentId、managedSessionId、terminalId、runId、sessionId、workspaceId、startId、ended、endReason，核对 bindings.json 的对应 agent/run；接管记录再看 source/target/recovery.fromSource，不能只按终端标题找窗口。
4. **受管隐藏终端 close-timeout**：在本轮代码下由用户明确发送一次 /restart-terminal。等待新隐藏 run running、terminalVisible=false，原 UUID、上下文和 resume/add-dir 参数一致；原 terminal ID 不再出现在 Paseo 终端列表，原 run 的 launch/<runId>.exit.json 或 SessionEnd/进程退出证据对应同一身份。身份不符或查询失败不得当作退出，不额外补键。
5. **已接管可见终端 close-timeout**：定位上述 ID 对应的项目工作区和可操作终端。用户先看清当前画面，完成或退出菜单/审批，必要时手动停止当前回合，再在空输入框退出 Claude；遇到已有草稿先由用户处理，不由桥接猜内容。等 SessionEnd（根登记和 runs 快照 ended=true，endReason 非 clear）以及 launch/<旧run>.exit.json 的 runId/agentId/pid/exitedAt 与该 launcher 对应。通过 Paseo 终端列表/工作区 UI 确认该终端已结束；若只剩已退出进程的终端页签，由用户关闭这个已核对 ID 的页签，再确认列表中没有旧 ID。若有可见子进程仍运行、退出回执缺失且无法以原 PID/创建时间证实退出，停止收尾交维护者，不强关、不写状态。
6. 终端确实退出后，回到同一对话再发送 /restart-terminal，等待 coordinator 将原 managed close-timeout 正常转为 archived，再启动新隐藏 run 到 running；旧绑定 archived/retired，新绑定保持相同 ACP/Claude UUID。若打算归档，**先完成这次恢复，再归档对话**，等 managed.state=archived 和 binding.archived=true、实际新 run 也已退出。不能直接归档一个 close-timeout 来假定它已清零：旧状态可能继续留存。接管恢复后应 hiddenRestartCompleted=true、queueStillFrozen=false、failure=null、pendingVisibleExit=false；inPlaceRestored 墓碑也可作为已恢复态。preparing/ready 未 completed 仍不合格。
7. **传统终端（无 managed 记录）**：读取 bindings.json[terminalId] 的 agentId/runId，和根登记、runs/<runId>.json 的 sessionId/workspaceId/startId 对齐；只操作该终端。用户在终端正常退出 Claude，等登记 ended=true、endReason 非 clear，并确认 Claude 进程已退出；传统启动没有 managed launcher 时不要求凭空产生 launch exit 文件。再关闭确认无运行任务的那个终端页签，终端列表无该 ID；coordinator 应把该旧 binding 标 archived=true，并冻结对应 run 快照。传统 /restart-terminal 只给手工恢复说明，不会代为关闭或启动，不能拿该命令当收尾。需要继续时按原 sessionId 从终端恢复，形成新 run；旧 binding/run 应保持归档。若竟有 managed close-timeout 记录指向它，先查明真实归属，按受管流程解决，不能删该记录蒙混通过。
8. 修复坏 JSON 时先保留原证据与完整备份，核对关联身份/实际运行状态；本只读脚本不负责修复。unknown effect 仍保留恢复入口，不把 unknown 改 done，不删除 gate 或按猜测补 Esc/Enter。

### 7. 回滚前直接运行只读检查

暂停入口后，在当前本轮代码还运行、完成上述收尾的情况下执行（部署后路径如下）：

\`\`\`powershell
node D:/CCSwitch/RemoteAgent/terminal-chat/tools/rollback-preflight.mjs D:/CCSwitch/RemoteAgent/terminal-chat-state/terminal-chat-registry
\`\`\`

若新代码尚未拷入线上，可运行 stage 中同名脚本检查同一个 registry。输出每条文件相对路径、身份和原因；closeTimeout、unfinishedTakeover、badJson 必须同时为 0、safe=true、退出码 0。脚本是状态检查，不连接 Paseo，**不能代替第 6 节对实际终端、run 和 PID 的核验**；读取失败/身份不明/有未知可见启动时不能回滚。活动可见 run 也须先切回隐藏或归档确认退出。

状态全零、实际进程确认、备份齐全后，保持入口暂停，停止新 coordinator/全部 bridge，最后再跑一次上述脚本确认没有新风险记录，然后整包回滚代码与 vendor；不盲目还原一份旧 registry 覆盖本轮已投递消息和回执。启动回滚版本后核验 PID/代码/daemon 版本相容与会话投影。若任何计数非零或版本不相容，维持新版本，按逐条文件修复后重检。

### 8. 风险与交回

- 仅假 Claude，未启动真 CLI、未调模型服务；真实 CLI TUI、生产部署和生产回滚未演练。N-3 通过真实 bridge 子进程加隔离 registry/SDK 边界验证；未额外在原生界面制造可见 close-timeout，且 owner 的不强关回归仍通过。
- Paseo 升级会再次改变 vendor/daemon 前提，部署前须确认仍为 0.15.2，否则按固定步骤重新同步、比对与全量验证。
- title 创建窗口仍为上一轮时间证据支持的推断；旧遗留的跨 UUID 手动 resume 生命周期、接管墓碑淘汰、孤立 launch 临时文件策略未扩范围。只读检查不自动修复损坏记录，不证明进程已经退出。

需要主会话：独立复验后决定部署，按第 6、7 节完成 coordinator/bridge 双换代与回滚检查。生成时间 ${p.at}。
`;
fs.appendFileSync(report,text,'utf8');console.log(JSON.stringify({report,treeHash:p.treeHash,appended:true}));
