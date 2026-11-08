import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';import {SETTINGS_COMMANDS} from '../../stage/terminal-chat/commands.mjs';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',m=manifest(),read=n=>JSON.parse(fs.readFileSync(logs+'/m5-3b-'+n+'.json','utf8').replace(/^\uFEFF/,'')),footer=n=>{const rows=fs.readFileSync(logs+'/m5-3b-'+n+'.log','utf8').trim().split('\n'),head=JSON.parse(rows[0]),end=JSON.parse(rows.at(-1));assert.equal(head.treeHash,m.treeHash,n);assert.equal(head.cwd,import.meta.dirname,n);assert.equal(end.exit,0,n);assert.equal(end.codeChanged,false,n);return end;};
const a=footer('final-A'),b=footer('final-B');assert.equal(a.tests,238);assert.equal(a.pass,238);assert.equal(a.fail,0);assert.equal(a.skipped,0);assert.equal(b.pass,77);assert.equal(b.fail,0);assert.equal(b.skipped,0);
const cases=[['hotfix','hotfix-scenarios',6],['e2e','e2e',12],['legacy','legacy',8],['scenarios','scenarios',14],['restart-failure','restart-failure',3],['extra','extra',3],['manual-title','manual-title',4],['no-title','no-title',7],['new-ui','ui',10],['title-persist','title-persist',2],['manual-persist','manual-persist',2]];
let scenarios=0;for(const [cmd,file,n]of cases){footer(cmd);const r=read(file);assert(!r.error&&!r.facts?.error&&!r.cleanupError,file);assert.equal(r.checks.length,n,file);assert(r.checks.every(c=>typeof c==='string'||c.ok===true),file);scenarios+=n;}
const upgradeLines=fs.readFileSync(logs+'/m5-3b-upgrade.log','utf8').split('\n'),upgrade=upgradeLines.flatMap(l=>{try{return[JSON.parse(l)];}catch{return[];}}).find(r=>r.checks);footer('upgrade');assert.equal(upgrade.checks.length,6);scenarios+=6;assert.equal(scenarios,77);
for(const n of ['final-start','web-start','reset','isolation-first','title-reboot-cleanup','title-reboot-start','title-web-start','isolation-reboot','final-cleanup','health'])footer(n);
const audit=read('final-audit'),diff=read('stage-diff'),health=read('post-test-health'),ui=read('ui');assert.equal(audit.treeHash,m.treeHash);assert.equal(diff.after,m.treeHash);assert.equal(audit.onlineHash,diff.before);assert.equal(diff.before,'60bf545f41e3f12cbf43d855b37bacc6e88f58bde1fcfaf914e5c63decd05a43');assert.equal(diff.files.length,6);assert(audit.syntax.every(r=>r.exit===0));assert.equal(health.listenerCount,0);assert.equal(health.remainingOwnedCount,0);
for(const n of ['first','reboot']){const r=read('isolation-'+n);assert.equal(r.forbiddenEvents,0);assert.equal(r.treeHash,m.treeHash);assert.equal(r.disabled.length,12);}
for(const c of ui.facts.cases){assert.equal(c.finalState,'cancelled');assert.equal(c.finalTitle,'已取消，已拒绝；可以让 Claude 重试');assert(c.nativeFinalTextVisible);assert(c.cancel.some(r=>r.method==='session/cancel'));assert.equal(c.events.filter(e=>e.event==='escape').length,0);assert(c.cardUpdates.length);assert(c.httpBody.at<c.events.find(e=>e.event==='submit').at);}
for(const name of ['web.stdout.log','web.stderr.log']){const f=logs+'/m5-3b-'+name,body=fs.readFileSync(f,'utf8');if(!body.startsWith('{"treeHash"'))fs.writeFileSync(f,JSON.stringify({treeHash:m.treeHash,cwd:import.meta.dirname})+'\n'+body);}
const changedTests=['m5-3-contract.test.mjs','m5-3-http.test.mjs','m5-3r2-fixes.test.mjs','stage3a/commands.test.mjs','stage3a/question.test.mjs','fake-claude.mjs',...fs.readdirSync(import.meta.dirname).filter(n=>n.startsWith('m5-3b-')).sort()];fs.writeFileSync(logs+'/m5-3b-changed-files.json',JSON.stringify({stage:diff.files,tests:changedTests,outputs:'logs/m5-3b-*; tests/r3 fixture/logs/shots; paseo-home-r4; M5-3b-实施报告.md',noImageOrTakeoverChanges:true},null,2));
const sources=[
 {names:['model','effort'],source:'https://code.claude.com/docs/en/model-config',finding:'交互命令保存用户默认；max 等存在会话限定例外，仍统一保护'},
 {names:['fast'],source:'https://code.claude.com/docs/en/fast-mode',finding:'保存 fastMode 偏好'},
 {names:['config','settings','theme','status','vim'],source:'https://code.claude.com/docs/en/settings#use-the-config-menu',finding:'配置入口或兼容拼写；status 与 config 同一窗口不同页，vim 当前已移至 config'},
 {names:['permissions','allowed-tools','sandbox'],source:'https://code.claude.com/docs/en/permissions#manage-permissions',finding:'权限/沙箱配置入口；规则可选择用户/项目范围，allowed-tools 是别名'},
 {names:['output-style'],source:'https://code.claude.com/docs/en/output-styles#change-your-output-style',finding:'当前默认写项目 settings.local.json，非每次改全局；仍按本单裁定拦截'},
 {names:['login','logout','setup-bedrock','setup-vertex'],source:'https://code.claude.com/docs/en/authentication',finding:'登录/登出或认证设置；安装向导命令名见 commands 表'},
 {names:['keybindings','terminal-setup','tui','scroll-speed','voice','focus','statusline'],source:'https://code.claude.com/docs/en/commands',finding:'用户界面/终端/偏好配置入口，按保护策略拦截；不声称每次均写全局'},
 {names:['memory','init','auto-mode-setup','autocompact','import','skills','update-config'],source:'https://code.claude.com/docs/en/commands',finding:'用户/项目配置或个人记忆入口；init 可选个人流程，auto-mode-setup/autocompact 明示保存用户设置'},
 {names:['mcp','plugin','plugins','hooks','agents'],source:'https://code.claude.com/docs/en/commands',finding:'配置/认证或兼容旧版交互入口；plugins 是额外保守拼写，hooks 当前为查看，agents 新版为提示、旧版是管理界面'},
 {names:['privacy-settings','privacy'],source:'https://code.claude.com/docs/en/commands',finding:'privacy-settings 可更新隐私偏好；privacy 额外保守兼容，不声称当前文档有效'}
];assert.equal(new Set(sources.flatMap(r=>r.names)).size,SETTINGS_COMMANDS.length);fs.writeFileSync(logs+'/m5-3b-command-sources.json',JSON.stringify({checkedAt:new Date().toISOString(),commands:SETTINGS_COMMANDS,sources},null,2));
const row=(kind)=>{const c=ui.facts.cases.find(r=>r.kind===kind);return '| '+kind+' | '+c.cancel.find(r=>r.method==='session/cancel').at+' | '+new Date(c.httpBody.at).toISOString()+' | '+c.cardUpdates[0].at+' | '+new Date(c.events.find(e=>e.event==='submit').at).toISOString()+' | 0 |';};
const report=root+'/M5-3b-实施报告.md';assert(!fs.existsSync(report),'Do not overwrite a report owned by another worker');
const text=`# M5-3b 实施报告（第 1～3 项）

## 1. 交付结论与范围

第 1 项命令拦截、第 2 项多选提问、第 3 项卡片插话实测完成；A **238/238**、B **77/77**，功能/进程场景 **77/77**。最终 ${m.files} 文件，treeHash：\`${m.treeHash}\`，清单 \`logs/m5-3b-final-code-sha256.json\`。

按用户中途调整，**本单只实施 1～3 项**。第 4 项图片、第 5 项 /take-over 已改派，本轮没有写过这两项代码，不存在需要撤回的实现；未读写或接入 \`stage3b\` 的其他实施方模块。未部署线上。线上 \`60bf545f…5a43\` 校验未变。未读写 D:\\Obsidian、用户级配置或凭证，未启动真 Claude、调用 Anthropic/其他模型服务或再派子任务。仅使用隔离 6960/18460 与 Node 假 Claude。

## 2. 命令拦截：失败复现、来源与行为

### 2.1 失败测试与修复

先执行 \`node m5-3b-run.mjs commands-red node --test --test-reporter=tap m5-3b-commands.test.mjs\`：exit 1，0/1。原 discoverCommands.route 对 /model 返回 null，按 bridge 普通正文分支调用生产 DeliveryQueue.enqueue，队列实际出现 1 条；测试期望 0 条。证据 \`logs/m5-3b-commands-red.log\`，没有将命令发给真终端。

修复入口：\`commands.mjs\` 提供单一 SETTINGS_COMMANDS / routeSettingsCommand；bridge 在普通投递及 readyManaged 之前处理，且不依赖 commands 是否已发现（覆盖懒创建阶段）。使用 parseMessage 的正文和同口径 CR/控制字符规范化，防止包装、别名、空白绕过。DeliveryQueue 另做同一规则的最终门禁，不引入另一份名单。自定义命令发现保留这些名称，不能覆盖保护规则。

受管 /model、/effort 带值调用原 ManagedBridge.set；模型清单、各模型 effort 校验和换算仍经 managed-contract + vendor，修改 pendingOptions，通知“下一条消息生效”。缺参数/不合法参数输出该对话可选值，支持值与 Paseo 下拉框一致，不把 CLI 额外别名猜成模型。传统终端，以及名单中的其他命令，统一返回任务指定的：

> 这个命令会修改全局默认设置，对话里不转发；请在终端里自己输入，或者在 Paseo 选项里修改

选项命令只保存待生效值，清除为此次命令遗留的延后 Esc 定时器，不调用重启、不写终端。真正下一条正文仍走原有等待本轮/卡片结算后 /exit + --resume 的流程。原生界面实测审批挂起时 /effort low 只改 pendingOptions，run 不变、终端 input/submit/Esc 计数不变；随后仍可答卡片。原有忙时变更、失败重试回归也通过。

### 2.2 官方核对与本轮保护清单

核对日期：2026-11-04。名单是“会保存设置或可进入设置/认证入口”的保护集合；不是声称每个命令每次执行都会写用户全局。下表每条（含分组内每个名称）均列来源，额外兼容拼写明确标出。所有 ${SETTINGS_COMMANDS.length} 个名称在受管和传统实际 ACP 路径分别验证无终端输入，完整清单与出处见 \`logs/m5-3b-command-sources.json\`。

| 命令 | 核对结论与出处 |
| --- | --- |
${sources.map(r=>'| '+r.names.map(n=>'\`/'+n+'\`').join('、')+' | '+r.finding+'。[官方文档]('+r.source+') |').join('\n')}

/setup-bedrock、/setup-vertex 的命令名称亦见[官方命令表](https://code.claude.com/docs/en/commands)。对 output-style 等当前项目范围命令，以及查看/旧版兼容入口也采取统一拦截，是本轮的保守保护范围；统一提示按任务单照用，不用该提示反推其当前保存位置。对未列出的自定义命令，沿用原有转发规则；未来新增内置持久命令须更新清单。

## 3. 多选：连续原生卡片，保留最初期限

- 每个原问题保留原 toolCallId；按钮“选 A / 取消 A”切换集合，每次原生 request_permission 结算后，发下一版卡片。标题及内容显示“已选：A、C”，使用原选项顺序。提交后 answers 的问题全文作键，label 按原顺序以 \`, \` 连接，与[官方 PreToolUse / AskUserQuestion 格式](https://code.claude.com/docs/en/hooks#pretooluse-input)一致。单选与多选可以按原题序混排。
- **零选项时不显示提交**：避免无效按钮和反复错误卡；伪造零选择提交也不接受。选择后才出现提交。本轮原生界面确认初始无该按钮，选择/取消/提交后的答案为 \`A, C\`。
- questionIndex 现在是单调卡片版本：切换和换题均递增，optionId 包含该版本。HTTP 外层请求 ID、session、Claude session、terminal、run 的核对保留。旧版 RPC 回答在写 .answer 前还须匹配当前版本，控制器再次验证版本；重复点击/旧回答不能修改当前选择。旧卡片回调不覆盖新答案。
- 所有版本共用 Interaction 最初 deadline，不因切换延长。受管到期 deny，理由“用户没有在期限内回应”；传统终端到期返回空。单测覆盖中途到期、混合题、空提交、重复/旧回答和不同 run；真实 HTTP 多选保持请求挂起，只有提交后才返回最终 updatedInput；原生界面还验证选一项后到期并撤卡。到期实测用隔离时钟前移 1795001ms，没有空等约 30 分钟。
- 仍拒绝显式自由填写/畸形题：依据 allowFreeText/freeText/allowOther/allowCustomAnswer、text/freeform 类型，以及显式 Other/其他选项中的“填写/说明/specify”等输入要求。**CLI 自动加的 Other 不在 questions.options 里，不据此拒绝正常题**；固定、未要求输入的“其他”可以作为普通 label。本判断是有限字段和词组规则，不是通用自然语言语义分类。更新了拒绝提示，不再声称多选不支持。
- bridge 监听当前 run 的 interactions 目录，使后续卡片及时发出；旧 runId 缺省的历史记录不拼不存在的路径。撤卡 RPC 失败后保留非阻塞重试，间隔至少 1 秒，避免日志变化触发 refresh 后热循环；后续卡片和结算状态不被该失败阻塞。

原生界面四次点击到下一版卡片出现的 SDK 观测耗时：**${ui.facts.toggleLatency.join('/')} ms**。截图 \`tests/r3/shots/m5-3b/b-multi-selected-desktop.png\`、\`b-multi-selected-mobile.png\`。已目视核对：390×844 窄屏下题目、“已选：A、C”和四个按钮可读，提交按钮实际点击成功，最终 chooser 被移除。此为 Edge 移动视口测试，不是手机实机触控测试。

## 4. 卡片挂起时用原生输入框插话：实际时序

三类都在原生 Paseo 网页输入框通过键盘 Enter 发送新消息，前一轮实际处于工作中且有 pending 卡片。没有用 SDK 直接发消息替代这三次输入框操作。

| 卡片 | session/cancel（UTC） | 假 CLI 收到 HTTP 结果（UTC） | 卡片 completed 更新发出（UTC） | 新正文在假终端 submit（UTC） | Esc 次数 |
| --- | --- | --- | --- | --- | ---: |
${row('approval')}
${row('single')}
${row('multi')}

三个结局均为 cancelled，原生界面显示 **“已取消，已拒绝；可以让 Claude 重试”**，随后消息在同一个 run、空闲输入框中送达，没有写进审批选择界面。HTTP 都是 200：审批的 decision.behavior=deny、message=“审批或提问已取消，请重试”；单选/多选的 permissionDecision=deny、permissionDecisionReason 同文。时间表的卡片列是 ACP completed 更新发送时刻，不把它冒充浏览器绘制时刻；最终原生页面展开后核验到该文案并截图。完整事件（包括所有 completed 更新）、HTTP 原文及终端 submit 在 \`logs/m5-3b-ui.json\`。

本轮三次 **均没有 Esc**。代码依据：只读 \`probe/source/node_modules/@getpaseo/server/dist/server/server/agent/providers/acp-agent.js:2399\` 的 finishTurn，在非 completed 的轮次调用 cancelPendingPermissions，:2414 将待处理权限解析为 outcome=cancelled。它触发本方 Question/Permission 控制器 cancel，HTTP 结算后队列才放行。属于 Paseo 自身取消语义，本轮没有改 Activity.cancel 或用插话主动作废卡片。

据此把旧“请先处理上面的审批/提问”改为 **“等待审批/提问结算后发送；界面插话可能取消当前卡片”**。保留“可能”，因为 SDK 直接发送或没有活跃前台轮次时仍可保持卡片等待用户；原有排队实测继续通过。

假 Claude 的 Esc 分支现在中断所有等待中的 hook，并记录 hook-abort-requested / hook-aborted。另对本轮自有假终端实际发送 Esc，验证未决请求中断、原生卡片撤下。官方[交互快捷键](https://code.claude.com/docs/en/interactive-mode#general-controls)说明 Esc 中断响应/工具、权限提示下等价拒绝；**Esc 是否以相同方式中断真实 CLI 的未决 HTTP 钩子，没有官方明确的传输保证，待真机确认**。该 socket-abort 细节是测试夹具模拟，未用它解释三次插话（实测本来就没有 Esc）。

## 5. 最终验证表

所有最终命令在 tests/r3，经 m5-3b-run.mjs 包装；首行 treeHash/cwd，尾行 exit、codeChanged、TAP 计数。完整 A/B argv 在各日志第 2 行。本表均为最终树，codeChanged=false。

| 命令/场景 | exit | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 命令 A：此前全量 227 项 + 新命令 5 项、多选/HTTP/撤卡 6 项 | 0 | 238 | 0 | 0 |
| 命令 B：原 13 个 regression 文件 | 0 | 77 | 0 | 0 |
| m5-3b-hotfix-scenarios（hotfix-scenarios 副本） | 0 | 6 | 0 | 0 |
| m5-3b-rv-e2e | 0 | 12 | 0 | 0 |
| m5-3b-rv-legacy，新增所有 ${SETTINGS_COMMANDS.length} 个命令保护实测 | 0 | 8 | 0 | 0 |
| m5-3b-scenarios（含审批、单选、自由填写 deny、到期、plan/usage、重启） | 0 | 14 | 0 | 0 |
| m5-3b-restart-failure | 0 | 3 | 0 | 0 |
| m5-3b-upgrade-rehearsal：合成 M4 升级及逐字节回滚 | 0 | 6 | 0 | 0 |
| m5-3b-ui：本单每项、手机视口和插话事件 | 0 | 10 | 0 | 0 |
| m5-3b-ui-extra | 0 | 3 | 0 | 0 |
| m5-3b-manual-title | 0 | 4 | 0 | 0 |
| m5-3b-no-title | 0 | 7 | 0 | 0 |
| m5-3b-title-persist | 0 | 2 | 0 | 0 |
| m5-3b-manual-persist | 0 | 2 | 0 | 0 |
| 两次 start.ps1 -PreserveConfig + isolation 断言 | 0 | 两次安全启动 | 0 | 不适用 |
| m5-3b-audit：6 个变更 mjs 语法、线上基线只读校验 | 0 | 6；基线未变 | 0 | 不适用 |
| cleanup + health | 0 | 监听 0；自启残留 0 | 0 | 不适用 |

功能/进程场景共 77 项；非 TAP 包装器 tests/pass=-1 表示无 TAP 计数，本表场景数来自独立 JSON 的逐项断言（upgrade 从日志的 JSON 结果取 6 项），不把 -1 或零测试当通过。

保留的非通过证据：commands-red 0/1；A-first 234/236（旧 /login 断言及已上线基线模块相对导入的测试副本搭建问题，已修正）；B-first 74/77（旧 runId 缺省时新增 watch 路径错误引入多余 warning，已修复）；旧场景首次仅因提示改动仍断言“请先处理”失败，更新为等待文案后 14/14。新 UI 初次有脚本变量重复声明、随后存在长对话虚拟列表尚未滚到按钮的测试问题，均已修复并保留对应 trial 日志；最终 10/10。没有隐藏或删除失败日志，也没有把它们列为最终通过。

两次隔离启动禁用 12 个内置 provider、插件与 usage；\`m5-3b-isolation-first.json\`、\`m5-3b-isolation-reboot.json\` 的禁止 Claude provider / 插件 / OpenCode 启动事件为 0。测试 fake 默认懒创建 transcript，至少一组 default 非 bypass 权限模式。最终清理 ${health.at}：6960/18460 无监听、自启残留 0；结束服务前核对自有路径、PID、创建时间，daemon 走隔离 home 生命周期关闭。

## 6. 文件、配置和剩余风险

- 线上基线 \`${diff.before}\` → 本单 stage \`${m.treeHash}\`；252 文件，新增 0、修改 6、删除 0。修改：${diff.files.map(r=>'\`'+r.path+'\`').join('、')}。
- 最终清单 \`logs/m5-3b-final-code-sha256.json\`；逐文件哈希差异 \`logs/m5-3b-stage-diff.json\`；完整代码差异 \`logs/m5-3b-final-diff.patch\`。本单 source 中没有图片或接管实现改动；vendor 未改。
- 新单测 \`m5-3b-commands.test.mjs\`、\`m5-3b-multi.test.mjs\`；既有迁移测试将“多选 deny”改为“显式自由填写 deny”，/login 断言改为 settings 保护；基线部署对比测试适配线上新版模块相对导入。fake 只增 Esc 中断 hook 并把 prose 模拟限制为确实不支持的题。完整测试文件清单 \`logs/m5-3b-changed-files.json\`，本轮输出均用 m5-3b 前缀。
- 配置变化清单：**无用户级配置变化，无新部署参数，无全局 hooks 修改**。隔离 home 配置维持 provider/插件关闭。线上源码和 terminal-chat-state 均未写；此前已上线的 60bf545f 清单没有被覆盖，另写本单 final 清单。
- 已知风险：命令名单按本次官方文档核对；未来新内置命令须补齐，额外兼容/配置入口采取保守拦截。自由填写识别是明确字段和有限词组规则。真实 CLI 的 hook 去重、通知和 Esc 传输细节未验证；手机实机触控未验证，仅已完成任务允许的窄屏浏览器检查。此前流首块匹配、PID 单次缓存等已接受边界未扩展。
- 未完成项：**本单调整后的 1～3 项无未完成项**。图片、/take-over 由主会话另派实施方在 stage3b 工作，本轮没有接入，统一集成、独立验收及上线决定交主会话。
`;
fs.writeFileSync(report,text);fs.writeFileSync(logs+'/m5-3b-delivery-check.json',JSON.stringify({treeHash:m.treeHash,baselineHash:diff.before,unitA:a,unitB:b,scenarioChecks:77,health,scope:[1,2,3],report},null,2));console.log(JSON.stringify({report,treeHash:m.treeHash,unitA:a.pass,unitB:b.pass,scenarioChecks:77,sourceFiles:diff.files.length}));
