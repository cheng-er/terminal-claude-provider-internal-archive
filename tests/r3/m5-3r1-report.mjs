import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',read=n=>JSON.parse(fs.readFileSync(logs+'/'+n,'utf8').replace(/^\uFEFF/,'')),audit=read('m5-3r1-final-audit.json'),before=read('m5-3r1-before-code-sha256.json'),health=read('m5-3r1-post-test-health.json'),usage=read('m5-3r1-usage-consumer.json'),replay=read('m5-3r1-replay.json'),extra=read('m5-3r1-extra.json'),title=read('m5-3r1-title-persist.json'),post=read('m5-3r1-scenario-post.json'),isolation=read('m5-3r1-isolation-evidence.json');
const footer=name=>{const lines=fs.readFileSync(logs+'/m5-3r1-'+name+'.log','utf8').trim().split('\n');assert.equal(JSON.parse(lines[0]).treeHash,audit.treeHash,name);const f=JSON.parse(lines.at(-1));assert.equal(f.exit,0,name);assert.equal(f.codeChanged,false,name);return f;};
for(const name of ['final-A','final-B','final-scenarios','final-hotfix-ui','final-e2e','final-legacy','final-upgrade','final-restart-failure','final-extra-ui','final-title-persist','final-cleanup','final-audit','final-replay','final-usage-consumer','final-evidence','final-health'])footer(name);
assert.equal(footer('final-A').pass,211);assert.equal(footer('final-B').pass,77);assert.equal(manifest().treeHash,audit.treeHash);assert.equal(before.treeHash,'3c644d64e44b6449caf546f2d2f529ca509c27530c3155957aee437d9d06a429');assert.equal(health.listenerCount,0);assert.equal(health.remainingOwnedCount,0);assert.equal(extra.error,undefined);assert.equal(title.error,undefined);assert.equal(extra.checks.length,3);assert.equal(title.checks.length,2);assert.equal(usage.consumerDiff,0);
const old=new Map(before.filesList.map(r=>[r.path,r.sha256])),r1added=audit.diff.added.filter(r=>!old.has(r.path)),r1modified=manifest().filesList.filter(r=>old.has(r.path)&&old.get(r.path)!==r.sha256);
const paths=rows=>rows.map(r=>'`'+r.path+'`').join('、'),sum=(label,key)=>replay.rows.reduce((n,r)=>n+r[label][key],0);
assert.equal(sum('after/stream-first','duplicateMessages'),0);assert.equal(sum('after/transcript-first','duplicateMessages'),0);assert.equal(sum('after/stream-first','mismapped'),0);
const text=`

## 返工 1

状态：**DONE_WITH_CONCERNS**。I-1、I-2、M-1～M-8 及新增两项裁定已处理；B-12 标题已实现并验证 daemon 重启保留；B-13 按“没有对应入口就报告”的裁定跳过；B-11 图片未实施，作为剩余项交回。/take-over 按本单排除。仅修改 stage/测试/报告，没有上线。

最终代码 **${audit.files} 文件 / ${audit.treeHash}**。更新清单：\`logs/m5-3-final-code-sha256.json\`；原 3c644d64 清单另存 \`logs/m5-3r1-before-code-sha256.json\`；差异与语法检查：\`logs/m5-3r1-final-audit.json\`。线上只读核对仍为 **${audit.onlineHash}**。本节覆盖前文已过时的风险/语义表述，尤其“等待本轮自然结束”、用量缺值、手工配置两项和完整 vendor 未执行的说法。

### 问题修前/修后及接入点

| 项目 | 修前复现/证据 | 本轮处理及修后结果 |
|---|---|---|
| I-1 重复显示 | 验收报告的真实 hook/API ID 不同、timestamp 早 1～20 秒；原时间窗拒绝兼容正文。新增真实形态红测失败，旧实现对 transcript-first 也重复。 | streaming.mjs 去掉时间窗；优先逐字相同，再取同 turn 范围里唯一、未占用的非空前缀候选；用户/人类 queued-command 记录划分 transcript turn。增加 transcript-first 已发布正文缓存，晚到流只关联、不重发；保持占用映射和短/长消息防错配。4 个 ID/时间/顺序样例、逐字优先样例及上一轮 78/3285、38/33、32/28 场景通过。 |
| I-1 只读真实回放 | 复用验收 repro 思路，线上目录只读，临时复制在 tests/r3/tmp，结束前核对目录归属后清理；仅输出计数。 | 当前 3 个 run 的正文记录已增长到 ${sum('after/stream-first','records')} 条。973af6ab 基线重复 **${sum('baseline/stream-first','duplicateMessages')} → 本轮 0**；3c644d64 为 ${sum('before/stream-first','duplicateMessages')} → 0；两种到达顺序本轮重复均为 0，错配均为 0。raw 未合并记录还保留 1 条 24 字正文：它没有对应流，属于合法 transcript-only，不能为了把所有 unmatched 归零而吞掉。日志同时保留原始指标、逐 index 去重后的 ledger 对比，未伪造回放来源。 |
| I-2 永久 pending | 红测中无主/过期行仍阻塞；真实子进程持有 HTTP，直接自行退出而不执行 close，旧行无人结算。 | pending 行持久化 owner(pid/token/startedAt)+deadline。独立 owner 心跳每秒更新，6 秒失联或 PID/身份消失、超过期限即取消成“已失效”；httpFinished=false、invalidated=true 明示没有 HTTP 回包证明，投递闸门放行，不能再发 chooser。普通正常结算仍保持 HTTP finish 后发布。 |
| I-2 换代/新 bridge | 原新持有方和新 bridge 都会重新发死卡。 | 新 HTTP owner 构造时取消前代行（即使 PID 仍存活但 token 不同）；coordinator 启动也回收无主/旧格式 pending。新 bridge 对 invalidated 行精确撤原生 chooser、发布“已失效”，不复发。旧 HTTP controller 观察 invalidated 后取消，不能覆盖已失效决定；晚答不写死信 .answer。 |
| I-2 归档清理/界面 | 原 run 结束后 pending 还留在 interactions。 | ManagedOwner 归档完成及 coordinator endBinding 清理对应 run 的 interactions/notifications；清理前校验普通目录、拒绝符号路径和越界 run。单测验证目录删除。原生 UI 实测只结束经 PID/CreationDate/命令核对的 HTTP 持有方，原 run 的 queued 消息恢复投递、卡片撤下，不必 /restart-terminal 或重发。 |
| M-1 撤销异常 | 红测 withdrawal 抛错时 poll reject，后续 pending 卡片和 transcript 被阻断。 | 逐行隔离；撤销异步、逐请求重试和记录 interaction-withdraw-error，不等待 15 秒 RPC 才处理后续行。完成状态仅发布一次，撤销失败也不阻断正文。回归通过。 |
| M-2 用量 | 旧规则不识别清单外 [1m]；缺 input 仍算 25；compact 缺 post 时 snapshot 与 UI 不一致。 | 后缀 trim/lowercase [1m] 一律 1000000；缺 input_tokens 按原生流式 guard 不发；缺 cache/output 仍按原生规则。compact 缺 postTokens **保留旧值/旧 snapshot，不发 usage_update**，不估算。stage3a/usage 同步。原生裸事件 26 组中 23 一致，3 个差别是两项 unknown model 的 used-only、以及无 post 的 capacity-only；再通过只读原生 ACP handleUsageUpdate guard 后，显示口径 **26/26** 一致：缺 used/size 的更新不能清空 ACP 占用。见 native-usage/usage-consumer JSON，未把裸事件差别藏掉。 |
| M-3 配置管理 | 原清单遗漏用户 attention.sh、不能自动回滚，两端不同 URL 可重复触发。 | deployment.mjs 新增显式 --interaction-hooks，默认不新增两项。PermissionRequest / PreToolUse(AskUserQuestion) 纳入 owned httpHooks；使用批准的 18468，按原数组追加保留 attention.sh，记字节备份，自动回滚。重复部署逐字节不变；也覆盖用户部署后另改设置时的局部回滚，保留用户项且删除空的 owned matcher 组。已启用项后续无 flag 部署保持 ownership，需回滚才移除。 |
| 命令 hook 去重裁定 | 全局命令带 Windows 路径、未引号 --runtime 和 owned marker；私有原字符串不同。 | hook-settings 与 deployment 共用 registrationCommand，字符串及 timeout=1 一致；HTTP 的 URL/header/超时也一致。采用“命令写法完全相同”方案；没有读取或重写用户全局设置。依据和原话见下节。 |
| 失败回退裁定 | owner 死亡/409/500 后可能退到隐藏原生审批，原来没有可见信号。 | 私有 settings 加官方 Notification matcher=permission_prompt，执行独立 hook/notify.mjs，直接落本地 marker，不依赖 HTTP。无有效卡片才提示固定文案。session 不一致时，必须有精确 managed agent+run 启动身份才允许发警告，跨 run 拒绝；这是发现 HTTP 409 的路径。原生 UI/真实独立 Node 进程测试通过，提示时未发送任何终端按键。 |
| M-4 重启提示 | 原提示总列 effort/model/mode。 | 仅列 effective→pending 的实际差异；只改 low 的活界面文案精确为“已按新的思考强度 low 重启终端”。live UI 断言通过。 |
| M-5 传统提示 | 原缺 transcript 时都让用户用无效的 /restart-terminal。 | DeliveryQueue 按 managed 区分。受管保留原提示；传统为“会话记录尚未出现，请到原终端检查 Claude 会话后重试”。两个分支均保留 queued，不写终端。 |
| M-6 忙时语义 | 上轮 finish-before-exit 的断言不能证明自然等待。 | 不修改 cancel/Esc 行为。改测试为忙时直接发送下一条，不先手动 finish；接受 Paseo 先 cancel/Esc 中断，再等终端可写而恢复重启。实测 busy→/exit ${post.busyToExitMs} ms，Esc 先于 /exit。**不是保证等这一轮自然结束。** |
| M-7 vendor 同步 | 安装目录没有默认 probe，相对路径不成立；完整 Electron 路径未执行。 | README 明写默认源仅适用作业目录，新增绝对 --rules-source。纯规则失败单独退出 42，stderr=PURE_RULE_SYNC_FAILED，完整同步失败不提交 SDK/vendor 替换。本轮已真实执行 ELECTRON_RUN_AS_NODE 的 Paseo.exe 完整同步，退出 0；规则/清单/SDK 比对和全部 A/B 通过。错误源路径测试退出 42。vendor 仅由同步器生成。 |
| M-8 取消文案 | 隐藏终端 HTTP abort 却说“已在终端处理”。 | 受管改“已取消”，传统保持“已在终端处理”；两种 controller 测试通过。 |

“已失效”后的放行只解除死卡闸门，仍经过原有 terminalState 菜单/草稿/忙状态检查，不表示可向原生菜单打字。失败回退只提示固定句：“终端里在等一个审批，但对话这边没接上。可以输入 /restart-terminal 重开（会保留上下文）。”没有添加自动按键。

### 文档依据

[官方 hooks 的 Hook handler fields](https://code.claude.com/docs/en/hooks#hook-handler-fields) 原话：**“If you define the same handler in more than one settings file, it runs once.”** 因此使用共享构造器，消除路径分隔符、参数引号、owned marker 和超时差别；这不是用假 Claude 宣称已验证真实 CLI 内部去重。

[官方 MessageDisplay input](https://code.claude.com/docs/en/hooks#messagedisplay-input) 说明 display message_id 与 API message id 不能关联，所以真实形态测试不再人为让两者相等。[官方 Notification](https://code.claude.com/docs/en/hooks#notification) 提供 permission_prompt 信号；终端场景通常有约 6 秒无输入/离开终端门槛，提示可能延迟，也依赖 CLI 支持该事件。独立命令型通知能在 HTTP owner 不在时工作；不拿终端截图或模型推测当信号。

### B 组处理

- **B-12 完成。** reader 接受带 sessionId 的 ai-title，TranscriptExtras 将 aiTitle 去重映射为 session_info_update.title。原生 ACP adapter 只将 title 存 runtimeInfo.extra，不直接改工作区标题，因此 bridge 同时用公开 DaemonClient.updateAgent(name) 持久化，失败记日志并重试，不阻断正文。界面见生成标题；完整停 daemon、清理旧进程、重启后，**在重新打开 agent 前** fetchAgent.title 已保留，随后原生 tab 仍显示。2 个持久化场景、title 单测红绿均通过。
- **B-13 按无入口裁定跳过。** [官方 fast mode](https://code.claude.com/docs/en/fast-mode) 已明确 fastMode settings/--settings；但当前 Generic ACP provider 未配置 configFeatureOptions，对话实际 features 只有 auto_accept，没有 fast mode 入口。证据在 m5-3r1-extra.json 的 titleAgent.features；只读源码 ACPAgentClient 默认 configFeatureOptions=[]。没有硬造开关、没有写全局 fastMode，也没有宣称实现了重启生效。若后续提供入口，仍须按 manifest.supportsFastMode 限制模型。
- **B-11 未做。** 已查明 Paseo toACPContentBlocks 会发送 image 的 data(base64)/mimeType；本实现仍未声明 promptCapabilities.image。真正支持还需要按 agent 存文件、类型/大小校验、路径与符号链接边界、重复消息幂等及归档清理/恢复策略，并跑附件完整生命周期场景。修复与原生多轮验证已占本轮主要预算，继续会明显超出余量，按返工单预算出口交回；现有“不支持图片”仍在，不把过滤 image 当成功。
- /take-over 本轮明确不做，前文设计仅供后续独立任务。

### 最终验证表

cwd：tests/r3。除 vendor 生成过程外，最终命令均由 m5-3r1-run.mjs 包装，首行记录同一最终 treeHash/cwd，末行 codeChanged=false 和退出码；完整 A/B 参数在日志第 2 行。非 TAP 的 -1 不是通过数，下表按明确场景断言列数。

| 命令 | 退出码 | 通过 | 失败 | 跳过 | 日志前缀 logs/m5-3r1- |
|---|---:|---:|---:|---:|---|
| A 原清单 + 上轮测试 + 本轮 fixes/lifecycle/title + 迁移 stage3a | 0 | 211 | 0 | 0 | final-A.log |
| B 原 13 个 M3 回归文件 | 0 | 77 | 0 | 0 | final-B.log |
| m5-3-scenarios.mjs | 0 | 14 场景 | 0 | 0 | final-scenarios.log/json |
| m5-3-restart-failure.mjs | 0 | 3 场景 | 0 | 0 | final-restart-failure.log；restart-failure.json |
| rv-e2e.mjs | 0 | 12 场景 | 0 | 0 | final-e2e.log；e2e.json |
| rv-legacy.mjs | 0 | 7 场景 | 0 | 0 | final-legacy.log；legacy.json |
| upgrade-rehearsal.mjs | 0 | 6 场景 | 0 | 0 | final-upgrade.log |
| hotfix-scenarios.mjs | 0 | 6 场景 | 0 | 0 | final-hotfix-ui.log；hotfix-scenarios.json |
| m5-3r1-ui-extra.mjs | 0 | 3 场景（I-2/通知/标题） | 0 | 0 | final-extra-ui.log；extra.json |
| m5-3r1-title-persist.mjs | 0 | 2 场景（重启前取持久值/原生 UI） | 0 | 0 | final-title-persist.log/json |
| m5-3r1-scenario-post.mjs | 0 | 2 追加核对，已含在 14 场景内 | 0 | 0 | final-scenario-post.log/json |
| 只读真实 stream replay | 0 | 两顺序 0 重复/0 错配 | 0 | 0 | final-replay.log；replay.json |
| native usage + 原生 ACP consumer 比对 | 0 | 26/26 显示口径；裸事件 23 相同/3 适配差别 | 0 未裁定差异 | 0 | final-native-usage.log；final-usage-consumer.log/json |
| node m5-3r1-audit.mjs | 0 | ${audit.syntax.length} 语法检查；线上基线哈希 | 0 | 0 | final-audit.log/json |
| 完整 Electron vendor-sync.mjs | 0 | SDK + 纯规则同步成功 | 0 | 0 | vendor.stdout.log、vendor.stderr.log（有 DEP0180 弃用警告） |
| 故意错误 --rules-source（包含于 A） | 42（预期） | 识别错误并保留原 vendor | 0 | 0 | lifecycle 测试；final-A.log |
| start.ps1、整 daemon 重启、cleanup、post-test health | 0 | 两端口 0/自有残留 0 | 0 | 0 | final-start、title-reboot-*、final-cleanup、final-health.log |

TAP **288/288**（211+77）；原生 UI/进程场景 **53/53**，post 的两项只是已有场景的追加核对，不重复相加。截图保存在 tests/r3/shots/m5-3r1/，包括到期、计划、独立警告、标题、重启后标题，已目检。最新 daemon 全日志断言禁止的 provider/plugin 事件为 0，12 个内置 provider 全禁用、usage=false、插件 preload 阻断；每次 start.ps1 都当场断言新日志。Paseo 在重启时重置 daemon.log，最后日志不冒充此前所有启动的完整日志，见 isolation-evidence.json 的 scope。

失败过程保留：初次 fixes 10 项 9 红；A-first 199/201（compact 新裁定与升级白名单两项旧期望）；部署幂等加严 11/12 后修复空 matcher 组；title 先红后绿。补测曾错误地在归档重放里找一次性重启提示，改为活界面断言；测试 PowerShell 后台子进程持管道导致等待，改为继承 stdio；隔离证据脚本错误假定 daemon 日志跨重启累积，已修正范围。均未用吞异常、跳过测试或关闭整个对话来掩盖。

### 差异与 vendor

相对 3c644d64，本轮新增 ${r1added.length} 个：${paths(r1added)}；修改 ${r1modified.length} 个：${paths(r1modified)}。

相对线上 973af6ab：新增 ${audit.diff.added.length} 个：${paths(audit.diff.added)}；修改 ${audit.diff.modified.length} 个：${paths(audit.diff.modified)}；删除 0。逐文件 byte/SHA 在最终清单中。

完整 vendor 同步是从已安装 app.asar 提取纯规则与 client SDK，未导入/复制 Claude provider/query/API 运行代码；规则源 agent.js SHA 仍为 cd72f73891d71b20d596e7facd87cec4124aa2241838675b1874a622ee2d7660，模型清单仍为 abaf0d9e67e667c6133bec7c1897e43c38fd2a76599d317a14022f01f8350ca2。规则字节/函数体及所有 vendor 清单哈希均由 A/B 复核。full sync 原始日志首行标记 post-sync 生成树哈希，不假装生成过程没有修改 VERSION；最终测试清单使用上面的最终树。

### 主会话部署命令与配置变化（本单未执行）

以下路径/URL 来自只读线上 backup-manifest.targets 和 runtime 的非凭证字段。先完成代码升级到安装目录，再在安装目录运行；不能从 stage 跑生产 deploy，否则 provider/hook 路径会指向 stage。

\`\`\`powershell
Set-Location 'D:\\CCSwitch\\RemoteAgent\\terminal-chat'
# 先仅查看计划；已批准的 HTTP 端口必须保持 18468
node .\\deploy.mjs --settings 'C:\\Users\\程环宇\\.claude\\settings.json' --config 'C:\\Users\\程环宇\\.paseo\\config.json' --state 'D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\backup-manifest.json' --url 'ws://127.0.0.1:16868/ws' --hook-port 18468 --interaction-hooks --claude-path 'C:\\Program Files\\nodejs\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
# 主会话获得用户部署批准后，用同一条命令加 --apply；需要时另加 --reload
\`\`\`

仅加 --interaction-hooks 才首次新增 hooks.PermissionRequest 和 matcher=AskUserQuestion 的 hooks.PreToolUse 两个 HTTP handler，timeout=1800，headers.X-Paseo-Terminal-Id=$PASEO_TERMINAL_ID，allowedEnvVars=[PASEO_TERMINAL_ID]；URL 分别是 http://127.0.0.1:18468/terminal-chat/PermissionRequest 和 /terminal-chat/PreToolUse。保留 attention.sh 与其他用户钩子；存在 HTTP allowlist 时仅追加需要的 owned URL，不绕开环境 allowlist。受管每进程私有 settings 另有命令型 Notification(permission_prompt)，不全局写该通知。

\`\`\`powershell
# 回滚先查看计划；主会话批准执行时再加 --apply
node .\\rollback.mjs --settings 'C:\\Users\\程环宇\\.claude\\settings.json' --config 'C:\\Users\\程环宇\\.paseo\\config.json' --state 'D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\backup-manifest.json'
\`\`\`

rollback 使用同一 manifest，按字节还原未被改动的配置；若用户另有修改，只删 owned hook/provider、保留 attention.sh 和新设置。配置修改前必须保留现有 manifest；不要手工追加这两项绕过 owned journal。

代码升级时 coordinator 和所有 bridge 都必须换代：按 token 正常停旧 coordinator，重载/重启 Paseo 的 terminal-claude agent，再核对两类进程创建时间晚于升级。正在运行的旧隐藏 Claude 直到显式重启或选项重启才带新 --settings；bridge 换代的未送出消息仍按既有规则取消并提示，不把热部署说成无损切换。18460 只用于隔离测试，不得写成全局 URL；本单没有接触 16868/6962/6963 服务。

### 剩余风险与边界

1. B-11 图片未实施；需主会话决定后续任务。B-13 是按无入口裁定跳过；/take-over 不在本轮范围。
2. 未启动真 Claude，真实去重、Notification 触发时机、updatedInput/本地审批行为仍依赖官方接口与后续经批准的实机验证。独立提示不会主动解决原生菜单；它不发送 Esc/正文。
3. PermissionRequest 没有 tool_use_id 时不按名称/hash 猜配，仍可能出现独立展示行；同 ID 非前缀文本修订的 ACP 追加式不可回撤限制仍在。本轮修复的是正常正文重复/跨消息错配，不把这些未验边界宣称根治。
4. 传统终端只能依 transcript 模型推断容量；记录不带 [1m]、且没有启动选项/SDK modelUsage 佐证时，不能得知真实 1M 配额，按已知模型清单处理。compact 缺 postTokens 保留旧占用，下一次有效 usage 才刷新。
5. 整轮写入限定 stage、stage3a/usage、tests、m5-3r1-* 日志及本报告，另按任务显式更新 m5-3-final-code-sha256.json；未覆写上一轮 m5/logs 证据。线上代码/状态、review/probe、用户级配置、凭证/.key 和 D:/Obsidian 均未写；未读取凭证或记忆库，未派子任务、未调用其他 AI CLI/模型代办。
6. ${health.at} 最后复查：6960/18460 监听 ${health.listenerCount}，自有进程残留 ${health.remainingOwnedCount}。收尾先 token 停 owner，再隔离 daemon lifecycle RPC，其他自有进程均按 PID/CreationDate/命令归属复核；最终 A 补测后又独立复查端口和进程。线上只读哈希仍是 973af6ab，不是一次已上线的变更。
`;
const file=root+'/M5-3-实施报告.md',existing=fs.readFileSync(file,'utf8');assert(!existing.includes('\n## 返工 1\n'),'返工 1 already exists; review instead of overwriting');fs.appendFileSync(file,text);console.log(JSON.stringify({report:file,treeHash:audit.treeHash,bytes:Buffer.byteLength(text)}));
