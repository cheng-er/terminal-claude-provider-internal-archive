import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..'),read=n=>JSON.parse(fs.readFileSync(path.join(root,'logs',n),'utf8').replace(/^\uFEFF/,'')),proof=read('m5-3f-final-proof.json'),audit=read('m5-3f-final-audit.json'),control=read('m5-3f-control-scenes.json'),takeover=read('m5-3f-takeover-scenes.json');
if(proof.treeHash!==audit.treeHash||proof.sceneChecks!==102)throw Error('Incomplete final evidence');
const list=rows=>rows.map(r=>'- `'+r.path+'`').join('\n'),testRows=proof.scenes.map(r=>'| `'+r.file+'` | 0 | '+r.checks+' 场景断言 | 0 | 0 |').join('\n');
const report=`# M5-3f 实施报告

状态：DONE_WITH_CONCERNS。完成 stage 接管集成、M5-3e 的 N-1～N-3、带参数 /resume 拦截，以及主会话追加的五项架构要求；未部署线上。所有验证只使用假 Claude。

## 1. 基线、范围与结果

- 开工核验：stage 与线上均为 254 文件，treeHash **${audit.baselineHash}**。开工清单：\`logs/m5-3f-before-code-sha256.json\`。
- 最终 stage：**${audit.files} 文件，treeHash ${proof.treeHash}**。完整清单：\`logs/m5-3f-final-code-sha256.json\`；差异：\`logs/m5-3f-final-diff.patch\`、\`m5-3f-stage-diff.json\`。
- 收尾复算线上仍为 **${audit.onlineHash}**。未改线上代码/state、用户级配置、review/probe、已验收 stage3b 原件；未读写 Obsidian、凭证或 .key，未启动真 Claude、其他 AI CLI 或模型服务。
- 独立模块九份文件与 \`m5-3d-r2-final-audit.json\` 的已验收 SHA-256 全部一致。stage 的 takeover-json-store 与原 json-store 字节一致；纯状态机仅补 originalSource，契约副本补共享启动构建、专用目录和恢复说明。

## 2. 接管接入

\`takeover-worker.mjs\` 由 coordinator/ManagedOwner 唯一驱动；bridge 只提交 takeoverRequest/restartRequest 和读取状态。任务 Map 防同进程重复驱动，换代继续持久检查点；普通 owner 在 stop/start/归档/回写之前检查接管 gate。收尾先暂停并排空 worker，再关闭 SDK，避免换代等待被误记成断网失败。

适配器涵盖：终端 inspect/正文/Enter/Esc、可见启动、关闭与 closeRun；双登记复核；绑定、队列、卡片墓碑/解除、owner 抑制、时钟和 effect 回执。CAS 与提交共用 recoveryLease；写终端再持 terminal lease，迁移多端租约按 terminal ID 排序。联合核对真实 agent、ACP、Claude UUID、terminal/run、项目/实际 workspace、cwd；查询失败抛错，绝不当终端不存在。

- inspect.promptEmpty 对应 terminalState.reason==='ready'；menu 对应 reason==='menu'，busy 独立核对。Enter 前复核逐字 /exit 草稿及本次正文回执；不向陌生草稿/菜单补按键。
- 可见标记由 launcher 环境写入 hook/register，并同步进当前登记与 runs 快照；切换前持登记锁复核两份。可见 source 的实际 workspace 按项目工作区核验，不能沿用旧隐藏 workspace。
- bindings.switch 更新 coordinator 内存并走原 save，再合并 managed 记录；running 分支合并当前目标映射，不复制整条旧映射、不覆盖扩展字段。旧映射退休；takeoverEpoch 与 b.epoch 分开。
- queue.release 跨 run 迁移 entries、recordMap、transcriptStarted、核验偏移和回放账本；writing/verifying/unverified 不变 queued。旧 run 转移标记同时挡投递和回写，bridge 新建目标 queue 后接续原 Activity。
- 接管 requested 即冻结入站和既有写 worker；期间新消息明确提示未送出，不偷偷排到目标终端。卡片作废时先结算 HTTP，再发布完成；run 墓碑与请求墓碑分离，就地恢复只解除本 operation 的 run 墓碑，旧问题的迟到回答继续拒绝。
- R2-M1：隐藏重启传 source 与 originalSource；原隐藏、可见两份旧 queued 都取消并提示重发，保留 ID/maps。R2-M2：补 takeOver(done+pendingVisibleExit) 崩溃检查点测试，退出通知补齐前 gate 仍关闭。R2-M3：存储用 \`registry/takeover/\` 专用目录；回执另在 takeover-effects。
- /take-over 加入命令列表，提示去掉“即将提供”。接管后菜单命令、/resume 参数走传统终端规则，卡片到期返回空。/show-terminal 定位真实可操作终端，只清理本 ACP 记录且归属核验一致的旧 viewer。可见 Claude 退出不自动起隐藏；显式 /restart-terminal 完成隐藏恢复握手后才放行。

## 3. 主会话追加的五项

| 要求 | 实现与证据 |
|---|---|
| 共享 LaunchSpec，保留 --add-dir | launch-spec.mjs 统一 buildLaunchSpec/launchArguments；受管初启、改选项重启、可见接管、切回隐藏均使用。source 的 effectiveArgs 同源，适配器核对 spec.args，禁止双公式漂移；私有 --settings 每 run 重建。架构单测比对四路径；原生隔离“隐藏发图→接管→再发图”均 delivered、同 UUID、两份文件逐字节相同，只有一份 --add-dir。 |
| 独立保投影 rebind | pollManaged 调用 rebindProjection，迁移分支不调用普通 bind。保留 reader/offset/file identity、normalizer/version、message IDs、transcript UUID、工具映射和流去重状态，只换终端连接/queue/stream 文件。真实 bridge 子进程+模拟 SDK 验证提前存在的可见输入/回复尾段补齐且旧投影不增加；原生 Paseo 验证浏览器字符键在可见终端提交后，同一对话只显示一次、旧历史不重放。 |
| 缺回执返回 unknown | receipts.read 缺失文件返回 unknown；只在已有 durable 回执明确 dispatched:false 时返回 absent。已 dispatch 的未知 Esc/正文不重发；Enter 仅凭相同 run 的退出证明可对账。可见终端改名用启动 job+登记核对，不依赖标题；未知启动且没目标/登记时不能仅凭列表为空宣布清理完。适配器测试断言 raw write 未增加，恢复入口保留。 |
| 坏卡片按 run 隔离 | interactionRows 逐记录解析/隔离，坏 JSON 返回 blocked 标记，不当成无待审批。该 run 的 pendingInteraction 保持 true，未知请求不能写 answer；bridge 提示并继续 transcript 读取，其他 run 正常轮询。显式重启清理前将原坏字节保存到 interaction-corrupt/<run>/。原生测试验证坏 run 的消息不进终端、transcript 继续、另一对话照常投递及恢复后可再发消息。 |
| cancel 快通道 | session/cancel 在入队前分派，和权限回复一样绕过 Promise 链；校验 ACP session，AbortController 中止 pendingOptions、普通就绪、已请求重启的等待；取消代次也挡尚未开工的旧 prompt。原生待选项忙等待取消延迟 **${control.facts.cancelLatencyMs} ms**，没有 /exit 或该消息输入。真实 bridge 子进程还验证错误 session 不取消、粘贴后取消仍补且只补一次 Enter。 |

相关单测：\`m5-3f-architecture.test.mjs\` 7 项；\`m5-3f-adapters.test.mjs\` 9 项。前者直接跑真实 bridge 子进程，不用产品测试开关。

## 4. M5-3e Minor 与命令裁定

- N-1：从 MENU_COMMANDS 移除 review，裸 /review 真实投递。
- N-2：附件 sweep 只跳过损坏清单所属对话的孤立清理，记录 agent/code/message，并汇总 skipped/errors；后面的受保护孤立文件和应淘汰对话继续处理。其他 I/O 错误不吞掉。
- N-3：拒收提示按图片序号说“第 N 张图片”，不计文字块；原生超限图验证“第 1 张图片未接收”。
- 隐藏受管 /resume <id> 精确提示：这个命令会把终端切到另一个会话。要接着某个旧会话聊，请新建对话；要在终端里自己操作，请用 /take-over
- 传统/已接管路径正常转发上述 /resume 参数；全局设置命令保护保留。多选及自由填写沿已上线裁定。
- 附件保留不改：归档保留，恢复记录超过 90 天或超出最新 500 条被淘汰后清理；归档、恢复重用附件、淘汰清理的隔离场景均重跑。

## 5. 最终验证

每份命令日志第一行记录同一最终 treeHash 与 cwd，末行 exit/codeChanged；完整 stdout/stderr 在日志内。非 TAP 场景的 runner 显示 -1，以下计数来自实际断言，不当作零测试通过。

| 命令/日志 | 退出码 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|
| node m5-3f-suite.mjs / final-A.log（原 A 加所有新测试及迁移测试） | 0 | 435 | 0 | 0 |
| 命令 B / final-B.log（13 份 M3 回归） | 0 | 77 | 0 | 0 |
${testRows}

合计：A/B **512 项**，隔离场景 **102 条断言**；原接管模块 128+7+10 迁移测试与新增 R2-M2 均包含在 A 内，未重复加数。固定 argv 见各日志第二行；复跑入口 \`tests/r3/m5-3f-all.mjs\`。纯规则 vendor 无新增、无改动，原来源/哈希比对通过。

最终证据门：\`m5-3f-final-proof.json\` 汇总命令、断言数、测试/fixture SHA、原模块哈希和健康检查；\`m5-3f-final-audit.json\` 复算线上及 stage 并做语法检查。两次 daemon 启动均断言 12 个内置 provider 禁用、usage 关闭、plugins 关闭，未见禁止插件事件；隔离只用 6960/18460。收尾监听数 **0**，自起进程残留 **0**，含真实 bridge 测试临时路径。

原生并发两次 /take-over：Paseo 接受一条、另一条被上游 active-run 约束拒绝，只有一次可见启动；状态机单测另外覆盖两个请求均到达时的 CAS 并发。排队消息如果在 bridge 收到命令前已被原生替换窗口取消，迁移保留取消状态，不重新投递。

开发失败/修正记录保留：A-first、takeover-first～eleventh、architecture-*、A-before-legacy-fixture-context、B-before-copy-dependencies、B-before-session-fixture 等日志。确认并修正了可见 workspace 映射、普通队列 managed 标记、coordinator 关闭时序；测试副本补依赖，旧心跳 fixture 补实际 context，取消回归使用真实 ACP session 并先确认入队，未删除原业务断言。集成测试模拟 SDK 已隔离 boot，不启动额外 coordinator；先前两个自起 fixture owner 已核对 PID/创建时间并用 token 停止，最终检查无残留。

## 6. 对比线上文件及配置

新增 ${audit.diff.added.length} 份：
${list(audit.diff.added)}

修改 ${audit.diff.modified.length} 份：
${list(audit.diff.modified)}

删除 ${audit.diff.removed.length} 份；vendor 变化 ${audit.vendor.length} 份。

用户级/上线需改配置清单：**无**。仅新增内部 takeoverRequest、terminalVisible/takeoverEpoch 及接管/回执/转移/损坏证据文件；私有启动 settings 和 --add-dir 都限本次进程。部署时沿原有配置和完整 registry 备份流程；本单未部署、未改生产端口和用户权限模式。

## 7. 已知限制与交回事项

1. 按任务硬边界未启动真 Claude。真实 CLI 的菜单画面、Esc/HTTP 中断、resume 和图片路径改写仍需另获授权的验收；假 CLI 的表现不冒充真实 CLI 证明。严格图文 receipt 不匹配仍给“未核实”，不自动重发。
2. raw sendTerminalInput 不是 exactly-once 接口。无法对账就冻结，可能需要维护者核验外部状态后恢复；不会为了自动完成而重按。/take-over、/restart-terminal 入口保留，但未知可见启动不能凭空判定已关闭。
3. 接管后的 /resume 已验证转发；假 CLI 不会据此切换 Claude UUID。手工切到另一 UUID 后的退出/切回隐藏闭环未验证，需主会话专项检查，不能将转发测试解释成这条闭环已通过。
4. 改绑前尾段补齐由真实 bridge+模拟 SDK 的确定性测试覆盖；原生浏览器实测物理终端输入是在改绑后。未把模拟 SDK 或窄屏视口当成真 CLI/手机实机。
5. 接管控制记录/退休墓碑按 ACP 留作恢复与防重放；独立联合淘汰策略未扩展，旧恢复记录淘汰后建议新建对话，不能据此承诺沿旧 ACP 自动恢复。

需要主会话：独立验收本 stage 与最终证据；通过后按既有部署流程上线。不需要用户级配置变更批准。

生成时间：${new Date().toISOString()}。
`;
fs.writeFileSync(path.join(root,'M5-3f-实施报告.md'),report);console.log('Report written: '+path.join(root,'M5-3f-实施报告.md'));
