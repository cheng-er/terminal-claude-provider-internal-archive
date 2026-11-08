import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=import.meta.dirname;
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const stage=path.join(root,'../../stage/terminal-chat');
const online=path.resolve(root,'../../../terminal-chat');
const manifest=[];
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())walk(f);else if(e.isFile()){if(/\.key$|\.credentials\.json$/i.test(e.name))throw Error('Forbidden filename in code tree');const name=path.relative(stage,f).replaceAll('\\','/');const original=path.join(online,name);manifest.push({file:name,sha256:hash(f),change:!fs.existsSync(original)?'新增':hash(original)===hash(f)?'相同':'修改'});}}}
walk(stage);manifest.sort((a,b)=>a.file.localeCompare(b.file));
fs.writeFileSync(path.join(root,'logs/final-code-sha256.json'),JSON.stringify(manifest,null,2));
const changed=manifest.filter(x=>x.change!=='相同');
const unit=fs.readFileSync(path.join(root,'logs/final-unit.log'),'utf8');
const native=JSON.parse(fs.readFileSync(path.join(root,'logs/native-ui.json'),'utf8'));
const cleanup=JSON.parse(fs.readFileSync(path.join(root,'logs/cleanup.json'),'utf8').replace(/^\uFEFF/,''));
const baseline=JSON.parse(fs.readFileSync(path.join(root,'logs/ui.json'),'utf8'));
const report=`# M4 实施报告（阶段交回，未完成）

状态：**BLOCKED**。交回时间：${new Date().toISOString()}。

已在 stage 副本实现并部分实测发送队列、核实、来源标头、频率保护、前台 ACP 生命周期、600ms 停止判定，以及 HTTP 流式接收与配置回退代码。**没有上线，也不具备上线条件。** 最新原生界面实测发现状态卡片跨轮次重复；第 ④ 段端到端验证、重启恢复和资源测试尚未完成。本轮工作量已明显超出可完成的验证范围，按工作守则第 9 条交回已完成部分和证据，保留现场文件并清理进程。

不能将本报告理解为“Paseo 已被证明无法支持此需求”。当前重复问题首先是桥接实现的待修缺陷；原生时间线按前台 turnId 归属是已查到的限制，需要继续修复和验证，而不是修改 Paseo 安装包或放宽不重复判据。

## 四段状态

① 部分完成：原即时 end_turn 版本的队列/核实界面基线通过；补充 2 已改成前台轮次，但新状态卡片去重失败。因此旧版通过结果不代表最终代码验收通过。

② 部分完成：来源限流单测通过；停止窗口、真人替换及点击停止已用原生界面实测。MCP、agent 环境 CLI、定时任务三条完整来源路径及循环限流端到端未补齐。

③ 部分完成：升级/降级隔离演练和最终单测通过。M3 回归 75 项是补充 2 之前的结果；最终版本完整回归、资源和重启测试未完成。

④ 代码及单测已写，HTTP 流式 UI、故障超时、两终端并发和工作卡片全生命周期未完成。非前缀全文差异仍未解决，不能宣称完整降级成立。

## 实现与重要规则

- 每个 run 持久化 FIFO 队列；30 分钟过期；写入前两次截图；识别不到完整输入框就不写。空队列停止 delivery 轮询，前台/外部工作期间 activity 另以 1 秒检查结束条件。
- 正文去除控制字符、统一换行；非真人加来源标头。缺省 allow；同源 6 条/10 分钟、全对话 30 条/小时，触发后暂停 30 分钟，真人消息恢复。现实现 20000 字限制包含标头，需复核与“正文限制”的差别。
- 只向绑定终端 bracketed paste，隔 150ms 发回车；写入边界前落盘；20 秒内只查此次写入快照之后的 transcript；匹配 user/queued_command 后落 UUID 映射；不自动重发。
- session/prompt 保留到 Stop、结束画面、作废/未核实或上限 6 小时。替换时旧前台回复 cancelled，新前台代表最新一条；已写入条目继续核实，不重新发送。
- cancel 取消未写队列并结束旧前台，等待 600ms；新 prompt 清除定时器。否则截图确认忙、正常输入框、非菜单后发一个 Esc，持久化 2 秒冷却；不发 Ctrl+C。
- MessageDisplay/Stop/StopFailure 接收端放 coordinator，只监听 127.0.0.1。落按终端分隔的流水后返回空正文 200。配置 timeout=1 秒，header 使用 $PASEO_TERMINAL_ID 并声明 allowedEnvVars。
- 流式按 session/turn/message/index 合并；hook message_id 不作为 transcript UUID。以时间、顺序及已发前缀匹配全文，保存映射、补缺失后缀；**非前缀差异仍抛 STREAM_TRANSCRIPT_MISMATCH，未满足全部降级要求**。
- 终端直接发起的 UserPromptSubmit 创建 15 秒更新卡片；前台不另建工作卡。外部活动状态目前未持久化，重启后恢复尚未验证。

## 最新阻断与根因线索

运行 native-ui.mjs：退出 1，${native.checks.filter(x=>x.passed).length} 项检查通过，${native.checks.filter(x=>!x.passed).length} 项失败。失败名：one final delivery card per message。原始数据 logs/native-ui.json、logs/native-ui.log；重复 callId 数量 ${native.duplicateCards?.length??'见原始记录'}。重复检查覆盖该测试对话保留的历史时间线，后续修复应另建干净测试对话，并分别检查本轮新增 ID 和 reload 全历史。

已定位两个必须一起处理的点：

1. ../stage/terminal-chat/bridge.mjs:37–38 的 pendingDeliveryUpdates 在直接推送时未删除同 ID 缓存；enqueue 发生在 activity.open 之前，最初卡片可能先缓存，之后旧状态在 idle 时再次发出。这是代码审查发现的明确风险，尚未修复/复验。
2. ../m2/logs/source-acp-agent.ts:3364 的 wrapTimeline 给更新附上当前 activeForegroundTurnId；相同 toolCallId 跨轮次更新不能仅靠桥接侧 ID 恒定保证原生时间线唯一。需要避免旧轮卡片被重新发到新轮或空闲轮，并验证 reload。

另有未决项：StopFailure 目前结束 end_turn 并发错误文字，尚未以原生出错状态验收；升级中断后 prepared manifest 的自动恢复未实现；流式映射写盘不是原子替换；HTTP allowlist 检查仅支持精确 URL，通配规则兼容未做；第一条记录触发外部工作的兜底未补齐；并发/损坏队列恢复需要加强验证。

## 关卡 1 与新停止结论

原生空闲时无停止按钮。前台运行时新真人消息走 cancel → prompt，智能体 steer/interrupt 同样能触发该序列。源码证据：../m2/logs/source-acp-agent.ts 的 startTurn（约 1985）、interrupt（约 2548）、canStopRuntime（2560）、wrapTimeline（3364）；另见 logs/source-session.js、logs/source-envelope.js。

旧关卡“不做 Esc”的结论已按补充 2 作废。新实测 20 个间隔（ms）：${JSON.stringify(native.intervals)}；最大 ${Math.max(...native.intervals)}ms，判定窗口 600ms。20 次真人替换无 Esc；原生停止按钮发一次 Esc，之后 2.1 秒无第二次；菜单中停止取消队列且不发 Esc。智能体 steer/interrupt 的关卡证据在 logs/gate-ui.json，但最终窗口版本三条来源完整回归尚未做，不能扩大这 20 次的结论。

30 秒假任务前台在 15 秒时仍运行，约 ${native.duration}ms 后结束，截图 shots/native-working-start.png、native-working-15s.png、native-complete.png、native-stopped.png、native-menu-cancelled.png。完成提醒的系统通知未独立断言；运行中/按钮/结束状态有界面证据。canStopRuntime 与重启行为尚未做完整最终验收。

## 测试台账与可复现命令

命令均在本 m4 目录运行，不要对线上目录或真实 Claude 运行 UI/发送测试。

| 验证 | 命令/日志 | 结果与适用范围 |
|---|---|---|
| 最终单元及文件演练 | node --test delivery.test.mjs activity.test.mjs streaming.test.mjs http-deployment.test.mjs upgrade.test.mjs；logs/final-unit.log | 退出 0；15 通过、0 失败、0 跳过。最终 stage |
| 原生前台与停止 UI | node native-ui.mjs；logs/native-ui.json | 退出 1；8 通过、1 失败。卡片重复，不能通过验收 |
| 初版 UI 基线 | node ui.mjs；logs/ui.json、logs/ui.log | 历史退出 0；${baseline.checks?.filter(x=>x.passed).length??38} 项通过；即时 end_turn 版本，不能直接复用于补充 2 |
| 关卡 UI | node gate-ui.mjs；logs/gate-ui.json、gate-ui-final.log | 历史 3 项通过；独立假 ACP 探针，未写真实终端 |
| M3 回归 | regression 下非 performance 的原有 *.test.mjs；logs/regression-tests.log | 历史退出 0；75 通过、0 失败、0 跳过；补充 2 后未全量重跑 |
| 清理 | ./cleanup.ps1；logs/cleanup.json、cleanup-targets.json | 退出 0；6960/18460 监听 0，残留自有进程 0，停止 ${cleanup.stoppedCount} 个自有进程 |

单测并不替代 UI 或真实 HTTP 链路。streaming 的“G16 no hook ledger”仅是无流水时的单元退化路径，不是断网/超时端到端测试。测试日志命名中的 G 编号不代表完整 G 项通过。

初版发送延迟 20 次中位数约 202.107ms、最大 205.536ms（logs/ui.json）；这是旧即时结束版本，不是最新前台版性能结论。MessageDisplay 20 次端到端延迟、空闲/排队/流式 CPU 与内存均未测出，不能报达标。

## G1–G25 验收矩阵

| 项 | 当前证据 / 缺口 |
|---|---|
| G1 | 初版界面提交/核实/回显去重、reload 有证据；守护进程重启未验；新版卡片重复失败 |
| G2 | 初版 busy 写入 queued_command 通过；新版替换已送达；需补新版回放 |
| G3 | 初版菜单/确认/草稿/详细/空白等阻塞后送达通过；新版菜单停止有证据 |
| G4 | 注入时钟 TTL 单测通过；非真实等候 30 分钟 |
| G5 | 结构与 ended 单测/初版 UI；完整生命周期交叉验证待补 |
| G6 | 两次截图之间状态变化单测通过 |
| G7 | 初版未核实 UI 通过；重启不重发单测通过；真实杀进程恢复待验 |
| G8 | 初版 5 条 FIFO 通过；新版 20 次替换无误 Esc；未写队列会按补充 2 被取消 |
| G9 | 信封/标头/block 单测、部分智能体卡片 UI；MCP、agent 环境 CLI、定时任务三路未全验 |
| G10 | 阈值/恢复单测；两个智能体真实循环未验 |
| G11 | 清洗、长度、图片单测/初版 UI；标头计入长度的语义待修 |
| G12 | 初版两终端 capture 隔离证据；流式并发不属于此项已验范围 |
| G13 | 新窗口、单 Esc、菜单取消已实测；全部来源和边界还需补验 |
| G14 | 历史 75 回归通过；最终全量回归和资源未验 |
| G15 | 仅流式代码/单测，20 次 UI 延迟、reload、重启未验 |
| G16 | 仅无流水单测；拒绝连接及 3 秒慢响应/1 秒超时未验 |
| G17 | 乱序、重复、空 final、缺批前缀补全单测通过；UI 与非前缀差异未验/未解决 |
| G18 | 两终端流式并发未验 |
| G19 | 工作状态代码/部分 activity 单测；四种终止完整 UI 未验 |
| G20 | 流式/空闲资源未验 |
| G21 | 30 秒前台、15 秒仍运行、按钮及结束已验；流式同轮和完成提醒未完整断言 |
| G22 | 20 次替换、间隔、无 Esc 通过；卡片重复失败 |
| G23 | 忙时一次 Esc、菜单不发通过；全部空闲/冷却边界还需最终集成验 |
| G24 | 前台进程被杀/守护进程重启未验 |
| G25 | 分流实现/单测；终端直接发起工作卡的完整 UI 未验 |

## 文件与哈希

完整 stage 文件清单（含 vendor）及 SHA256：logs/final-code-sha256.json。下面是相对线上只读代码的差异列表；比较只读取代码文件，不读取用户配置。这是交回时比较，不是线上目录初始哈希审计。

| 文件（../stage/terminal-chat/ 下） | 类型 | SHA256 |
|---|---|---|
${changed.map(x=>`| ${x.file} | ${x.change} | ${x.sha256} |`).join('\n')}

作业入口：delivery.test.mjs、activity.test.mjs、streaming.test.mjs、http-deployment.test.mjs、upgrade.test.mjs；假终端 fake-claude.mjs，假钩子 fake-hook.mjs；隔离 start.ps1/start-web.ps1/start-hooks.ps1；CDP cdp.mjs，原生测试 native-ui.mjs；升级 upgrade.mjs/upgrade-lib.mjs、回退 downgrade.mjs；绑定 reload-bound.mjs。start-hooks.ps1 的切换尝试曾因旧静态服务占用 18460 失败，PID 创建时间比较已改但未重跑，不能当作接收器部署成功。

## 升级、降级与钩子部署说明（只交脚本，当前禁止上线）

upgrade/downgrade 默认 dry-run，需要 --apply 才写入；必须显式传入绝对 target 和 backup，拒绝目录重叠、符号链接及安装后外部变更。完整备份原目标，逐文件 SHA256 校验；vendor 哈希不变时不改。隔离升级、重复升级、重复降级、字节一致已在最终 15 项测试中演练，详细前后哈希见 logs/upgrade-evidence.json 和隔离测试备份 manifest。

用法（占位符必须换成主会话确定的隔离/正式绝对路径；本轮未执行正式目标）：

    node upgrade.mjs --target <代码绝对目录> --backup <新备份绝对目录>
    node upgrade.mjs --target <代码绝对目录> --backup <同一备份目录> --apply
    node downgrade.mjs --target <代码绝对目录> --backup <同一备份目录>
    node downgrade.mjs --target <代码绝对目录> --backup <同一备份目录> --apply

如后续验收通过，预期顺序是：代码 dry-run/备份/升级 → 原 deploy.mjs 带显式 --settings、--config、--state、--url、--hook-port 参数预览再 apply → 对既有 coordinator 做受控重启以加载监听配置 → reload-bound.mjs 只刷新绑定匹配的本功能 agent。部署文件必须来自实际安装目标，否则 command 会绑定 stage 路径。回退先用同版本 rollback.mjs 恢复自己钩子/配置，再降级代码并受控重新加载。用户级配置和正式端口均留给主会话，本单未操作。

reload-bound.mjs 要求 --registry 和 --url；默认列出，--apply 才 reload。新代码不会自动替换已运行的旧 bridge。现有 deploy/rollback 隔离单测验证了三种 HTTP hook 不覆盖无关条目、重复部署及字节恢复；**全套代码+钩子+coordinator 升降级组合端到端未验**。安装中断后的 prepared 状态恢复必须补测/改进后才能正式使用。

## 合规、文档与清理

从未对真实 Claude 发送消息；不读登录凭证，不调 Anthropic API，不改 Claude Code 程序；线上 terminal-chat、supervision 只读；未访问 D:/Obsidian、用户配置或 16868。只在 6960 与 18460 建服务；Edge 使用隔离 profile 和 CDP pipe。只通过 staged 官方 SDK sendTerminalInput 给以下假终端写入：

| 名称 | terminalId | 程序 |
|---|---|---|
| alpha | 1e13e478-d7dc-478f-8079-47c7c7d051f4 | m4/fake-claude.mjs |
| beta | ba499992-3458-4d6d-bfd6-7ead290162e0 | m4/fake-claude.mjs |
| native-alpha | 2e255a99-1b74-4f3e-adec-5d7c7e95f678 | m4/fake-claude.mjs |
| native-beta | eaeb12b6-529b-495b-8385-ade4c1df6251 | m4/fake-claude.mjs |

gate-agent.mjs 是独立假 ACP 关卡探针，不写终端。终端创建结果在 fixture/terminal-*.json；输入证据在 fake 日志；进程 receipts 在 logs/processes.ndjson。

终端写入位置只有 ../stage/terminal-chat/bridge.mjs:138 的 SDK 适配器，调用源 delivery.mjs:133（正文 bracketed paste）、135（一次回车）、147（Esc）。真实屏幕只读取提供的 fixtures/screens/real-89c9.ndjson。

文档依据来自 ../m2/logs/source-hooks.md：MessageDisplay 约 1603 行，header/env 约 497–498 行，HTTP 失败及空 2xx 约 1028–1033 行。此处未完成官方在线真源复核，也未完成 G16 实测，所以不把文档语义当作故障测试证据。

清理结果：${cleanup.at}，核对自有 PID 和创建时间后停止 ${cleanup.stoppedCount} 个进程；6960、18460 监听数 ${cleanup.listenerCount}；自有残留数 ${cleanup.remainingOwnedCount}。保留 stage、fixture、截图和日志供复验。恢复隔离环境前先读 start.ps1：它会重写隔离配置，gate provider 需重建；不要盲目重跑 setup.mjs/native-setup.mjs 覆盖已登记身份。旧 UI 脚本预期即时 end_turn，不能作为最新版本全量验收脚本直接使用。

## 需要主会话 / 接续顺序

需要安排继续实施和完整复验；没有请求放宽边界或上线。优先修复 bridge 卡片缓存及跨轮次归属，在全新假对话复现并通过去重检查；之后完善非前缀流式对齐与错误状态。再完成 G9/G10/G15–20/G24/G25、最终 M3 回归、资源采样和组合升降级。若调查确认 ACP 无法原位替换非前缀流式文字，再向主会话提交具体受限场景与展示方案裁定，不能现在先宣称兼容。
`;
fs.writeFileSync(path.join(root,'实施报告.md'),report);
console.log(JSON.stringify({report:path.join(root,'实施报告.md'),changedFiles:changed.length,totalStageFiles:manifest.length,unitLogPresent:unit.includes('15'),cleanup:cleanup.listenerCount}));
