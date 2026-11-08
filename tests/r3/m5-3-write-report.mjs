import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=path.resolve(import.meta.dirname,'../..'),read=n=>JSON.parse(fs.readFileSync(root+'/logs/'+n,'utf8').replace(/^\uFEFF/,''));
const audit=read('m5-3-final-audit.json'),proof=read('m5-3-final-evidence.json'),cleanup=read('m5-3-cleanup.json'),scenarios=read('m5-3-scenarios.json'),failure=read('m5-3-restart-failure.json');
assert.equal(manifest().treeHash,audit.treeHash);assert.equal(cleanup.listenerCount,0);assert.equal(cleanup.remainingOwnedCount,0);assert.equal(scenarios.error,undefined);assert.equal(scenarios.checks.length,14);assert.equal(failure.error,undefined);assert.equal(failure.checks.length,3);
const footer=name=>{const rows=fs.readFileSync(root+'/logs/m5-3-'+name+'.log','utf8').trim().split('\n');return JSON.parse(rows.at(-1));};
for(const name of ['final-A','final-B','final-scenarios','final-restart-failure','final-e2e','final-legacy','final-upgrade','final-hotfix-ui','final-cleanup','final-audit','final-evidence']){assert.equal(footer(name).exit,0,name);assert.equal(footer(name).codeChanged,false,name);}
assert.equal(footer('final-A').pass,191);assert.equal(footer('final-B').pass,77);
const table=audit.vendor.map(r=>`| ${r.path} | ${r.sha256} |`).join('\n');
const files=kind=>audit.diff[kind].map(r=>'`'+r.path+'`').join('、');
const text=`# M5-3 实施报告

状态：**DONE_WITH_CONCERNS**。A 组接入、修复与隔离回归已交付到 stage；B 组本轮仅交接设计/调查结果，未实现。A-8 修复了跨消息误关联，原始三次线上正文未提供，同 ID 非前缀改写仍有限制，见风险。未部署线上。

根目录：\`D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m5/\`。最终代码 248 文件，treeHash **${audit.treeHash}**。清单：\`logs/m5-3-final-code-sha256.json\`；差异及语法证据：\`logs/m5-3-final-audit.json\`。只读核对线上基线仍为 **${audit.onlineHash}**。

## 1. 各项实现与接入点

| 项目 | 实现及证据边界 |
|---|---|
| A-1 审批/单选 | 新增 permission/question/interaction + HTTP owner hook-interactions + ACP mailbox interactions。hook-server 接 PermissionRequest、PreToolUse AskUserQuestion。managed-launcher 写 registry/launch/<runId>.settings.json，经进程参数 --settings 注入，不写用户配置。身份同时核对 ACP session、Claude session、terminal、run；每个请求独立 UUID、questionIndex，状态同步原子结算。|
| 到期策略 | 钩子 timeout=1800，截止为 HTTP 到达时间+1795 秒。隐藏受管返回 deny，message/permissionDecisionReason 为“用户没有在期限内回应”，卡片为“已过期，已拒绝；可以让 Claude 重试”。可见传统终端返回空 body，卡片为“已过期，请到终端处理”。|
| 不支持的提问 | 多选、自由填写、空/畸形/重复选项等一律 deny。理由原样：“这个界面不支持多选或自由填写的提问。请改为在回复正文里写出问题和选项，用户会在下一条消息里回答。”通知原样：“Claude 的提问含多选或自由填写，已请它改在正文里问。”传统/受管同规则。|
| HTTP/卡片顺序 | HookInteractions 等待 response finish/close 后，才落 httpFinished completion；bridge 只消费此完成行。真实 Paseo 没有本项目可用的 ACP 单卡 cancel 通知：通过公开 daemon API，严格匹配 rawRequest._meta 的请求 ID + toolCallId，逐张 respondToPermissionAndWait(deny) 撤销过期/终端先处理的 chooser。该动作发生在 HTTP 结算后，迟到的 chooser 回答不能覆盖原决定。未关闭整个会话。|
| 双端竞态 | 隔离原生 Paseo 中同时挂两张卡，让假终端 abort 第一张 HTTP：只撤第一张，第二张仍可允许，连接继续。单测覆盖答案/超时/绑定变化/迟到回答/HTTP abort 的一次结算与顺序。terminal-first 的测试信号是可精确关联的 HTTP 断开，不声称验证了真 Claude 的本地按键事件。|
| 卡片期间新消息 | DeliveryQueue.inspect 首先核对 pending mailbox；新消息保持 queued，不向终端写字符；状态显示“请先处理上面的审批/提问”。结算后自动投递。原生按钮允许、拒绝、单选与排队已实测。|
| A-2 ExitPlanMode | 计划正文保留为工具内容；审批与 transcript 使用同 tool_use_id，通用行转 tool_call_update，最终结果仍保留计划及审批状态。隔离 timeline 按 callId 计数恰为 1；另有计划审批截图。没有 tool_use_id 时采用独立展示 ID，不能保证与 transcript 物理合并，未用名称/hash 猜配。|
| A-3 plan/todo/thinking | reader 持有 TranscriptExtras；bridge.accept 经现有有序 publish/readiness 路径发原生 plan、agent_thought_chunk。TodoWrite/Task* 规则复用 task-state；thinking 只转实际记录的 thinking 文本；回放去重沿原有缓存路径。原生 timeline 有 reasoning/todo。截图证明 todo 入口；thinking/usage 的精确值以原生 daemon timeline/agent snapshot 断言为证，未把折叠面板截图当成展开内容证明。|
| A-4 用量 | stage 与 stage3a/usage.mjs 同步为 input+cache_creation+cache_read+output，复用 vendor readUsageTokenTotal/ClaudeContextUsageState；同一 message 的演化快照去重，不把不同 message 占用相加。启动模型优先，否则 assistant.message.model；无法查容量则不发 update。缺失计数按原生纯规则处理；全 0 与原生一样不报告有效占用。|
| compact | 查到旧验收 fixture 的 system/compact_boundary，字段是 compactMetadata.postTokens；8 条样本全部有可用 postTokens。另兼容原生 parser 支持的 compact_metadata/compactionMetadata 及 post_tokens。直接复用 buildCompactionUsageEvent；post 缺失时不推算，snapshot 清除已用数，不向 ACP 编造新值。字段调查仅输出键名及数值，见 compact-evidence.json；8 组原生/本地逐项相等见 final-evidence.json。|
| 容量裁定差异 | 任务括注“[1m] 100 万，其他 20 万”与钉住的原生 manifest 不完全一致：opus-5/5-5 等本身就是 100 万。实际严格查 vendor 清单，保持原生一致；opus-4-6=200000，opus-4-6[1m]=1000000。每个清单模型容量都有比对测试。请主会话知悉此处取原生清单为准。|
| A-5 命令 | discoverCommands 读取用户/项目 .claude/commands 的 frontmatter 描述，不读取命令正文；available_commands_update 发桥接 show-terminal/restart-terminal 及批准的 compact/context/cost 和自定义命令。桥接命令本地处理；其他 slash 命令作为正文送终端。传统 restart 给出人工恢复提示。B-10 take-over 未加入，以免列出不可执行命令。|
| A-6 中途改选项 | ManagedBridge 保存 pending/effective 差异，思考取值与 next-turn 原生规则经 vendor 复用，界面提示“下一条消息生效”。改回原值即取消待生效。下一条消息等本轮/卡片结束，复用 owner stop/start：旧终端 /exit，新终端带旧 sessionId 的 --resume 和新参数；就绪才投递。没有向终端写 /model、/effort。失败显示“消息尚未送出…/restart-terminal…重新发送”，避免宣称投递成功。|
| A-6 验收 | 改回 high 后不重启；忙时改 low 并立即发下一消息，finish 前不退出，finish 后旧 run /exit、新 run --resume 原 session+--effort low；注入一次重启退出码 23，界面有失败提示，/restart-terminal 重试成功后重发可投递。后两项有原生 UI/真实假进程证据。|
| A-7 N-5 | probe-only ManagedBridge.open 不落 recovery-access 孤儿；仅 committed/load 访问持久化。|
| A-7 N-6 | cleanup 每个 recoveryLease 单独 catch 并记录 managed-cleanup-skipped，继续其余项和 owner tick；定点 EACCES 故障注入验证两项均跳过、循环继续。|
| A-7 N-7 | awaitingTranscript 同时排除 registration 和 session.userPromptSeen。首条投递在 UserPromptSubmit 与文件真正落盘之间，仅在本条 verifyDeadline 内暂缓 reader，送达仍由真实 transcript 校验决定。|
| A-7 N-8 | 已见用户输入/已有尝试却缺 transcript 时，保留 queued，提示“会话记录尚未出现，请用 /restart-terminal 检查并重试”，无“已送达”假成功。|
| A-8 stream mismatch | 删除“同 session 里第一个时间接近的消息”的错误配对；优先精确 message_id/uuid，否则仅接受唯一、非空、正文前缀兼容的候选。78 短消息后跟 3285 长消息、transcript 反序到达的 fixture 红/绿验证通过。38/33、32/28 用不同消息身份、相近时刻的合成样本验证不互相吞内容。三次线上原正文和身份未提供，不能认定已逐字复现原事故；同 ID 非前缀修订限制见风险。|
| A-9 registry | 重建 tests/r3/sol-registry；旧目录完整移到 tests/r3/m5-3-prior-registry-20261104164714。没有把旧验收登记混入新运行。隔离 home 原有历史工作区未清库，场景均按新 workspace/agent/run 精确标识。|

## 2. 最终验证

所有下表命令 cwd 为 tests/r3；由 node m5-3-run.mjs <日志名> <命令> 包装。每份命令日志首行均记录最终 treeHash 和 cwd，末行有退出码/代码是否改变。TAP 的 0 tests 或 skipped 不计通过；非 TAP 场景按显式断言单列。

| 命令 | 退出码 | 通过 | 失败 | 跳过 | 日志 |
|---|---:|---:|---:|---:|---|
| 命令 A + sol-rework + hotfix-lazy + 新测试 + stage3a/*.test.mjs | 0 | 191 | 0 | 0 | m5-3-final-A.log |
| 命令 B（原 13 个 M3 回归文件） | 0 | 77 | 0 | 0 | m5-3-final-B.log |
| powershell start.ps1 -PreserveConfig | 0 | 隔离启动断言 | 0 | 0 | m5-3-final-start.log |
| node m5-3-scenarios.mjs | 0 | 14 场景 | 0 | 0 | m5-3-final-scenarios.log；m5-3-scenarios.json |
| node m5-3-restart-failure.mjs | 0 | 3 场景 | 0 | 0 | m5-3-final-restart-failure.log；同名 json |
| node rv-e2e.mjs | 0 | 12 场景 | 0 | 0 | m5-3-final-e2e.log |
| node rv-legacy.mjs | 0 | 7 场景 | 0 | 0 | m5-3-final-legacy.log |
| node upgrade-rehearsal.mjs | 0 | 6 场景 | 0 | 0 | m5-3-final-upgrade.log |
| node hotfix-scenarios.mjs | 0 | 6 场景 | 0 | 0 | m5-3-final-hotfix-ui.log |
| node m5-3-final-evidence.mjs | 0 | 8 compact 对比；隔离日志断言 | 0 | 0 | m5-3-final-evidence.log/json |
| node m5-3-audit.mjs | 0 | 25 语法检查；线上基线哈希 | 0 | 0 | m5-3-final-audit.log/json |
| powershell m5-3-cleanup.ps1 | 0 | 两端口监听 0，自有残留 0 | 0 | 0 | m5-3-final-cleanup.log；m5-3-cleanup.json |

TAP 共 268/268；独立 UI/进程场景 48/48。stage3a 的 64 项已迁入 tests/r3/stage3a，包含于 191；不是另加一次重复计数。A/B 的完整逐文件参数在对应日志第 2 行。syntax 只检查本次新增/改动的 mjs；未声称执行了真实 Claude 或所有 Windows 版本验证。

截图在 tests/r3/shots/：m5-3-approval（原生按钮）、m5-3-expired（展开后显示精确到期文案）、m5-3-plan-approval（计划正文+允许/拒绝）、m5-3-plan-thinking-usage（todo 入口）、m5-3-restart-failed。截图已目检；精确 token 数来自 native agent snapshot 的 lastUsage：131/200000。

测试工具沿用已有 CDP pipe 浏览器，不开调试 TCP 端口；修正了 document.body 尚未加载时的等待。补截图期间曾因原生折叠工具面板/DOM 点击目标产生额外失败，保留 navigation-failure、shot-target-failure、dom-click-failure、collapsed-panel-failure 等日志；最终不以能否展开一个折叠面板替代 timeline 内容断言。早期单测/迁移失败及红绿日志也保留；以 final-* 结果为最终证据。

## 3. vendor 来源、文件与哈希

纯规则均通过 vendor-sync.mjs --rules-only 生成，不手改 vendor；源码来自 probe/source 的 Paseo 0.15.0 只读快照。agent.js SHA-256：cd72f73891d71b20d596e7facd87cec4124aa2241838675b1874a622ee2d7660。task-state/provider-notices 字节级复制；usage/compaction、thinking 校验/setter 只抽纯函数，不复制 provider/query/SDK/API/进程逻辑。VERSION 与 NOTICE 记录来源；原有模型清单保持字节不变（abaf0d9e67e667c6133bec7c1897e43c38fd2a76599d317a14022f01f8350ca2）。

| 新增/更新文件 | SHA-256 |
|---|---|
${table}

规则同步及函数体/哈希比对单测已跑；完整 Electron SDK vendor-sync 刷新路径只做语法/代码审查，未执行全量替换。该路径已补成同时生成纯规则，避免升级 SDK 时丢失新增模块。--rules-only 在此作业目录读取 probe/source；上线安装包若不带 probe，应使用完整 Electron 同步路径或另行提供只读上游路径。

## 4. 相比线上基线的文件差异

新增 17 个：${files('added')}。

修改 11 个：${files('modified')}。

删除：无。完整逐文件 byte/SHA-256 在 final-code-sha256.json，原始/最终差异在 final-audit.json。stage3a 只调整 usage.mjs；测试迁移到 tests/r3/stage3a，未改原 stage3a 其他模块。测试目录中补假进程控制、HTTP/竞态/UI 用例、日志包装、隔离防护和收尾脚本；旧用例中“thinking 不展示/下次启动生效/缺记录抛出”预期按本轮新行为更新；非前缀旧测试补 message_id，避免继续依赖已删除的时间猜配。升级白名单同步新增文件，而非屏蔽整个差异检查。

## 5. 上线需改配置清单（本单没有执行）

受管路径：**无需改 ~/.claude/settings.json、~/.claude.json 或用户级 Paseo 配置**。需要现有受管 runtime 有实际 hookPort（由 coordinator 监听）；外部共用 HTTP 服务时可用 externalHookPort。本轮测试用 externalHookPort=18460。生产端口不要直接照抄测试值；主会话沿已批准 runtime 的 hookPort。启动 settings 文件是 registry 内进程私有文件。

传统终端如要用新审批/提问，需要由主会话交用户批准后，在 \`~/.claude/settings.json\` 保留现有项、增加以下两项。未读该用户文件，故“改前”指 M5-2 部署器管理的基线，不断言用户另有的自定义 hook 是否存在。

| 文件/字段 | 改前 | 改后 |
|---|---|---|
| ~/.claude/settings.json → hooks.PermissionRequest | M5-2 deployment.mjs 不生成此项 | 加一个 HTTP hook；URL http://127.0.0.1:<已批准 hookPort>/terminal-chat/PermissionRequest；timeout=1800；headers.X-Paseo-Terminal-Id=$PASEO_TERMINAL_ID；allowedEnvVars=[PASEO_TERMINAL_ID] |
| 同文件 → hooks.PreToolUse | M5-2 deployment.mjs 不生成 AskUserQuestion 项 | 加 matcher=AskUserQuestion；相同 headers/allowedEnvVars；URL 末段 PreToolUse；timeout=1800 |

现有 SessionStart/UserPromptSubmit/SessionEnd 与 MessageDisplay/Stop/StopFailure 配置保持已有所有权与回滚记录。本轮没有更新 deployment.mjs 的全局配置写入器；不能只运行旧 deploy 就声称传统交互 hook 已装好。也可由主会话批准为某个传统 Claude 启动附 --settings 私有文件，避免全局变更。~/.claude.json、~/.paseo/config.json 无新增必改项。受管进程私有 settings 与已有全局同类 hooks 的真实 CLI 合并行为未由假进程证明，上线前应评估是否重复注册；现有登记/流式索引具幂等防护。

## 6. B 组交接

本轮 A 组及多轮原生隔离验收已占用主要实施/验收预算；B-10～13 涉及绑定迁移、附件生命周期、标题持久化和选项扩展，若继续需要再跑完整生命周期回归，按任务单允许先交回。未列出不可执行的命令或选项，不把“查过源码”算已实现。

- **B-10 /take-over：仅设计，未加命令。** 建议增加持久化 takeover intent/state machine：冻结新消息并等待/结算交互卡片；忙时 Esc；/exit 等 SessionEnd/exit receipt；关闭旧隐藏终端；在原项目可见 workspace 按有效参数+--resume 原 Claude session 启动新 terminal；待新登记身份校验成功后，以同一 ACP 对话原子切换 terminal/run，标 terminalVisible=true，再放行队列。之后按传统到期规则。失败保留原 session/intent 明确“接管失败、消息未送出”，允许重试，不能先改绑再启动。风险：owner 自动恢复可能再起隐藏副本；archive/lease/ACL/队列 recordMap/只读 viewer 都假定受管隐藏身份，需加迁移代次和单一所有者，避免双写、双终端及回放重复。当前绑定改动较大，按任务单不硬做。
- **B-11 图片：未实施。** 初始化仍未声明 promptCapabilities.image，正文路径落盘、agent 附件目录及归档清理均未补。后续需先核实 Paseo ACP image/resource 形式、MIME/大小/目录边界与归档保留策略，不能只把 image block 静默过滤当支持。
- **B-12 ai-title：已调查，未映射。** probe/source/.../providers/acp-agent.js 的 session_info_update 分支调用 handleSessionInfoUpdate，后者写 currentTitle/lastActivityAt；客户端确有接收路径。仍需补 transcript ai-title → session_info_update，并测试 daemon/工作区标题是否随事件持久化。当前没有新增映射。
- **B-13 fast mode：未实施。** [官方 fast mode 文档](https://code.claude.com/docs/en/fast-mode) 说明 settings 的 fastMode；[CLI 文档](https://code.claude.com/docs/en/cli-reference) 有 --settings。不是“没有官方依据”而跳过；应在后续扩展 pending/effective、进程 settings 和重启回归，并遵守模型清单 supportsFastMode。未向用户配置写 fastMode。

## 7. 边界、收尾与已知风险

1. **真实 CLI 未验证（按任务限制）。** 所有 Claude 会话均 Node 假进程；没有启动真 Claude、读取 credentials/.key、调用 Anthropic API或向其他 AI 派任务。updatedInput、真实权限事件是否含 tool_use_id、本地终端选择是否及时断开 HTTP、多个 settings 层 hook 合并的真机行为仍需主会话安排批准后的实机验收。
2. **缺 tool_use_id 的合并限制。** 不按名称/输入 hash 猜配。此类权限卡独立 ID 可能与 transcript 工具行并列；ExitPlanMode “仅一行”的集成断言覆盖明确提供同 ID 的场景，不能外推到没有 ID 的真实 hook。
3. **同 ID 非前缀修订仍有残差。** ACP 文本是追加式，已发文字无法撤回。此路径仍记录 stream-transcript-mismatch 并保留已流出的内容；回放可取 canonical transcript，但不能宣称直播文字与 canonical 完全一致。已修的是错误跨消息配对；线上 38/33、32/28 的真实原因需要原始关联字段/正文，不能只凭长度断言均已根治。
4. **隔离边界事件已纠正，不能隐去。** 本轮第一次 start 只显式禁用 claude/provider 插件，Paseo provider-snapshot 自动启动过 OpenCode discovery（daemon pid=27476，child pid=8796，port=13894，refCount=0，随后 code=1 退出），并非代办或发送模型消息；这次早期启动未完全符合仅双测试端口的预期。现已在 tests/r3/start.ps1 禁用全部 12 个内置 provider，并重启重跑最终场景。最终 daemon pid=${proof.currentDaemonPid} 的 forbidden provider/plugin 活动为 0；原始三行事件与最终断言都保存在 final-evidence.json，未改线上配置。此前 home 日志还有旧轮次 discovery，未当作本轮零活动证据。
5. **未做 B 组，未部署。** 主会话需决定剩余项任务分配、容量括注与原生清单差异、缺 ID 的展示策略，并审批传统配置清单。不要将本报告等同真实 Claude 上线许可。
6. **收尾完成。** ${cleanup.at}：6960/18460 监听 ${cleanup.listenerCount}，自有进程残留 ${cleanup.remainingOwnedCount}。先 token 正常停 owner，再隔离 daemon lifecycle RPC；仅对自有路径/后代且 PID+CreationDate 复核一致的进程收尾。未操作 16868/6962/6963 或用户终端。三个继承场景脚本曾覆写 logs/m5-2-r4-rv-e2e.json、m5-2-r4-legacy.json、m5-2-r4-hotfix-scenarios.json，超出了本单仅可写 m5-3-* 的前缀边界。已改脚本输出并复制本轮结果为 m5-3-e2e.json / m5-3-legacy.json / m5-3-hotfix-scenarios.json；原先旧 JSON 内容没有备份，无法据当前材料恢复，须主会话知悉。最终独立证据以带哈希的 m5-3-* 日志为准。本轮未写 review/probe、线上代码/状态、用户配置或 D:/Obsidian。
`;
fs.writeFileSync(root+'/M5-3-实施报告.md',text);console.log(JSON.stringify({report:root+'/M5-3-实施报告.md',bytes:Buffer.byteLength(text),treeHash:audit.treeHash}));
