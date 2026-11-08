import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {manifest,sha256} from './support/manifest.mjs';
const m=path.resolve(import.meta.dirname,'..'),hash='3ae0a67673611278bef69f99c3efdc67265cad1225adb379ec9d5645f9e3a002',B5a='aa9e03bab152b9f15378c2dc69144ea5734a9213f8d00998f63558d3db5ea81b',B3='18e242c22d750e5e68022dc1a94f35606adadad67399575895b436be00676269',stage=path.join(m,'stage/terminal-chat'),sut=path.join(m,'artifacts/snapshots',hash,'terminal-chat');
const final=manifest(sut),source=manifest(stage);if(final.treeHash!==hash||source.treeHash!==hash)throw Error('Stage or final snapshot changed');
const read=f=>JSON.parse(fs.readFileSync(path.join(m,f),'utf8')),baseline=manifest(path.join(m,'artifacts/snapshots',B5a,'terminal-chat')),liveBaseline=manifest(path.join(m,'artifacts/snapshots',B3,'terminal-chat'));
const changed=b=>final.filesList.filter(x=>b.filesList.find(y=>y.path===x.path)?.sha256!==x.sha256).map(x=>x.path),against5a=changed(baseline),against3=changed(liveBaseline);
const line=(file,needle)=>{const text=fs.readFileSync(path.join(stage,file),'utf8'),i=text.indexOf(needle);if(i<0)throw Error('Missing location '+needle);return 'stage/terminal-chat/'+file+':'+(text.slice(0,i).split('\n').length);};
let diff='';for(const f of against5a){const old=path.join(baseline.root,f),fresh=path.join(stage,f);if(fs.existsSync(old)){const r=spawnSync('git',['diff','--no-index','--',old,fresh],{encoding:'utf8',windowsHide:true});if(r.status>1)throw Error(r.stderr);diff+=r.stdout;}else diff+='--- /dev/null\n+++ b/'+f+'\n'+fs.readFileSync(fresh,'utf8').split('\n').map(l=>'+'+l).join('\n')+'\n';}
fs.writeFileSync(path.join(m,'logs/m5-5b-vs-B5a.diff'),diff);fs.writeFileSync(path.join(m,'logs/m5-5b-final-code-sha256.json'),JSON.stringify(final,null,2));fs.writeFileSync(path.join(m,'logs/m5-5b-baseline-code-sha256.json'),JSON.stringify(baseline,null,2));fs.writeFileSync(path.join(m,'logs/m5-5b-differences.json'),JSON.stringify({candidate:hash,B5a,B3jk2:B3,changedVsB5a:against5a,changedVsB3jk2:against3},null,2));
const originalGates=fs.existsSync(path.join(m,'logs/m5-5b-final-gates.json'))?read('logs/m5-5b-final-gates.json'):[],gates=[...originalGates];for(const id of ['35-ui-focus','36-ui-final']){const file='artifacts/runs/m5-5b-'+id+'/manifest.json';if(fs.existsSync(path.join(m,file))){const r=read(file);gates.push({id,hash:r.beforeHash,suite:r.suite,profile:r.profile,exitCode:r.exitCode,counts:r.counts,cleanup:r.cleanup?.ok,validation:r.validation,manifest:file});}}const finalUi=gates.filter(g=>g.suite==='ui'&&g.profile==='ui').at(-1),complete=originalGates.length===14&&originalGates[0].exitCode===1&&originalGates.slice(1,-1).every(g=>g.exitCode===0&&g.cleanup&&g.validation?.ok)&&finalUi?.exitCode===0&&finalUi.cleanup&&finalUi.validation?.ok;fs.writeFileSync(path.join(m,'logs/m5-5b-complete-gates.json'),JSON.stringify({effectiveFinalUi:finalUi?.id,records:gates},null,2));
const allRuns=[];for(const e of fs.readdirSync(path.join(m,'artifacts/runs'),{withFileTypes:true}).filter(e=>e.isDirectory()&&/^m5-5b-/.test(e.name))){const file='artifacts/runs/'+e.name+'/manifest.json';if(fs.existsSync(path.join(m,file))){const r=read(file);allRuns.push({id:e.name,hash:r.beforeHash,suite:r.suite,profile:r.profile,exitCode:r.exitCode,counts:r.counts,failures:r.runs?.flatMap(x=>x.failures??[]),error:r.error,cleanup:r.cleanup?.ok,validation:r.validation,manifest:file});}}
fs.writeFileSync(path.join(m,'logs/m5-5b-results.json'),JSON.stringify({finalHash:hash,finalGatesComplete:complete,runs:allRuns,interrupted:'logs/m5-5b-12-interrupted.json',mutation:'logs/m5-5b-esc-mutation.json'},null,2));
const contexts=[];for(const r of allRuns.filter(r=>r.exitCode!==0)){const root=path.dirname(path.join(m,r.manifest));for(const f of fs.readdirSync(root).filter(n=>/^s1t-.*\.log$/.test(n))){const lines=fs.readFileSync(path.join(root,f),'utf8').split('\n');for(let i=0;i<lines.length;i++)if(/^not ok \d+ -/.test(lines[i])||lines[i].includes('"error":'))contexts.push({run:r.id,file:f,line:i+1,context:lines.slice(Math.max(0,i-2),i+45).join('\n')});}}
fs.writeFileSync(path.join(m,'logs/m5-5b-failure-contexts.json'),JSON.stringify(contexts,null,2));
const counts=r=>r.counts?[r.counts.pass,r.counts.fail,r.counts.skip].join(' / '):'未知',table=gates.map(r=>`| ${r.id} | ${r.id==='20'?'B5a':'B5b'} / ${r.suite} / ${r.profile} | ${r.exitCode} | ${counts(r)} | ${r.cleanup?'true':'false'} |`).join('\n');
const shots=['m5-5b-agent-progress','m5-5b-always-allow','m5-5b-task-notification','m5-5b-autonomous-working','m5-5b-replay','m5-5b-compact-incomplete'].map(n=>'artifacts/runs/m5-5b-36-ui-final/evidence/shots/'+n+'.png');
const cleanupFile='logs/m5-5b-final-cleanup.json',cleanup=fs.existsSync(path.join(m,cleanupFile))?read(cleanupFile):null;
const report=`# M5-5b 实施报告

状态：${complete?'DONE_WITH_CONCERNS：功能及补充 1 已完成，最终闸门通过；ACP 全局工作状态限制见第 3 节。':'BLOCKED：三项功能及补充 1 已完成并冻结候选；完整 UI 的既有 runtime-reset 超时且汇总计数无效，不能认定为闸门通过的 B5b。'}

## 1. 起点与冻结物

- 开工已核对 stage 等于 B5a：\`${B5a}\`；267 文件。任务单的起点检查通过后才改产品代码。
- 最终候选 B5b：\`${hash}\`；${final.files} 文件。
- 冻结路径：\`m5/artifacts/snapshots/${hash}/terminal-chat/\`。stage 与冻结副本逐文件 SHA256 相同。
- 清单：\`logs/m5-5b-final-code-sha256.json\`；B5a 清单：\`logs/m5-5b-baseline-code-sha256.json\`；差异：\`logs/m5-5b-vs-B5a.diff\`、\`logs/m5-5b-differences.json\`。
- B5a 现已通过 Opus 验收，补充 1 授权在 5b 内处理 I-1 / I-2 / M-1；M-2～M-8 按补充单不做。本轮没有部署线上。

## 2. 三项实现与原生依据

### 2.1 Agent 卡里的子智能体进度

- \`${line('plugin/server/reader.mjs','export class SubagentReader')}\`：读取会话同名目录下 subagents/agent-*.jsonl，用 .meta.json.toolUseId 关联主线 Agent/Task。只读直接子文件，拒绝目录链接/非普通文件；meta 限 64KB，缺失或暂坏时保留已聚合的进度，后续轮询补关联。会话身份不符明确拒绝；半行和 UTF-8 跨字节沿用 TranscriptReader 的完整行游标。删除子文件/换会话/关闭 bridge 时关闭文件句柄。
- \`${line('subagents.mjs','export class SubagentProgress')}\`、\`${line('plugin/server/parser.mjs','acceptSubagent(record')}\`：聚合子工具输入/结果、thinking、assistant 文本；去重后更新父工具卡的 subagentText。没有父 Agent/Task 的孤儿/孙智能体不能创建主线卡。父 tool_result.agentId 可作缺 meta 时的关联；主文件内联 isSidechain 也走相同路径。
- \`${line('bridge.mjs','const children=await childReader.poll')}\`：先缓存子记录、再重放父声明，防止历史中已完成父卡被普通工具窗口淘汰后丢进度。每条有效增量按同一父 toolCallId 发布 tool_call_update；子记录不进入 delivery、activity、streaming、usage 或主线 assistant 消息。
- \`${line('plugin/server/parser.mjs','const launched=')}\`：async_launched / isAsync 是启动回执，保持运行；前台最终结果及对应 task notification 才结算。仍运行的 Agent/Task 不被普通 300 项窗口淘汰；普通窗口未放大。
- \`${line('bridge.mjs','subagentDirectory(reg.transcriptPath)')}\`：watch 子目录，目录尚未出现时沿用 1 秒 fallback 轮询；有效记录到达即更新，没有额外 15 秒节流。原生 SDK 是逐帧更新，我们的延迟仍受 TUI 落盘与 1 秒轮询限制。
- 有界显示：每个子智能体保留最近 100 个进度项、每项正文最多 4000 字符、卡内最多 24000 字符、去重记忆 4000 条；这是进度摘要，不替代原始子会话文件。原始 JSONL 不改写。

原生对照：\`probe/source-0.15.2/node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/sidechain-tracker.js:22–110,163–237\`；同目录 \`transcript-history.js:131–217\`、\`subagents/replay-source.js:132–141,179–230\`。任务指定 scratchpad 的 \`claude-agent.js:3800–3818\` 表明父卡只属于主级声明，不能把孙智能体压平。本实现沿 ACP 的现有工具内容承载进度，不新增 provider_subagent 私有协议。

### 2.2 审批「总是允许」

- \`${line('permission.mjs','this.#suggestions =')}\`、\`${line('permission.mjs','const decision =')}\`：仅非空数组追加 kind/optionId=allow_always；深拷贝完整建议数组，只有显式选中它才原样放入 decision.updatedPermissions。allow_once、reject_once、超时、终端抢答和身份校验保持原有逻辑，未改 interaction / hook 注册。
- session：仅本次会话；localSettings：本项目，仅本机，.claude/settings.local.json；projectSettings：本项目，随项目共享，.claude/settings.json；userSettings：所有项目，写入全局配置 ~/.claude/settings.json。多个 destination 在同一选项中逐一列出。未知 destination 明写“未知存储位置”，不伪造规则或改写建议。
- 原生多条建议依据：任务指定 scratchpad 的 \`claude-agent.js:1794–1796\` 逐条复制 options.suggestions；\`:2313\` 回交 updatedPermissions，\`:4288–4293\` 的 normalizePermissionUpdates 处理整个数组，不只取首条。该原生函数还会过滤不识别的规则类型；本单按用户“原样回传建议”的明确裁定保留完整输入，包含 setMode 等条目，不套用定位报告建议的过滤器。
- 全部测试仅检查 fake hook 返回 JSON，未把 updatedPermissions 写入本机 settings.json。未来真实 Claude 在用户选择 userSettings 时会按建议修改全局配置，按钮已明确告知。

### 2.3 自动续轮通知

- \`${line('task-notifications.mjs','export function taskNotification')}\`：只新增 task-notification user origin；无 origin/human 的旧通知兼容保留，其他非 human origin 继续不显示。兼容 system/task_notification 和 queue-operation/enqueue，remove/dequeue 不入展示。
- \`${line('plugin/server/parser.mjs','notification(record,envelope)')}\`：tool-use-id 命中已有 Agent/Task 时更新同一卡的结果和终态；其余创建稳定 ID 的合成通知卡，例如后台 Bash。通知正文上限 24000 字符，超过时明确标注截断。
- \`${line('task-notifications.mjs','export class TaskNotifications')}\`：按规范字段与剩余正文形成签名，各来源独立计数，同一次 queue/user 合并而真正后续同文事件保留。无 UUID 的 queue 行再用“会话 + 字节偏移”作记录身份，避免同毫秒同文的两次 enqueue 被误吞。重放 ID 稳定。
- 删除原 parser 中不可达的 task-notification 旧分支，保持一套通知逻辑。

原生对照：上述 Claude 目录 \`task-notification-tool-call.js:115–175,179–230,240–322\`（包含 assignTaskNotificationReplayIds）；scratchpad \`claude-agent.js:4398–4420\`（结果归属父工具卡）。

## 3. 自动续轮工作状态实测结论

- B5a 隔离 UI：run 02，2/2，退出 0。fake 终端处于 busy，通知已写入 user/task-notification，assistant 回复可见，但 agent.status=idle，且没有正在工作的工具卡。截图 \`artifacts/runs/m5-5b-02/evidence/shots/m5-5b-baseline-autonomous-status.png\`；原始 timeline/DOM：同轮 evidence/m5-5b-baseline-ui.json。
- \`${line('activity.mjs',"if(!replay&&r.type==='user'")}\`：实时收到已交付 task-notification 时复用 external activity，发“Claude 正在工作”状态卡；遇 assistant end_turn、Stop/StopFailure 或现有终端检查结算。历史重放不启动新工作卡，不制造 session/prompt，也不改 Paseo。
- 最终 UI 的原始状态、timeline 和截图见 run 36-ui-final 的 evidence/m5-5b-ui.json 与下节截图。工作卡为 running/in_progress；ACP 对话的全局 agent.status 仍为 idle。工作卡遵循 Paseo 的工具分组，可能收在折叠组内，展开后可见。
- **登记：全局“正在工作/停止”轮次状态属于“原生有、做不到”**。原生 Claude provider 在 SDK init/result 上发自主 turn_started/turn_completed（scratchpad claude-agent.js:3253–3278,3490–3511）；Paseo ACP 只对客户端发起的 prompt 建立轮次（scratchpad acp-agent.js:1228–1246,2335–2355）。工具卡可展示工作进度，但无法仅靠现有 ACP unsolicited update 合法切换全局轮次。本次没有伪造 prompt。

## 4. 补充 1

### I-1：没有 boundary 的 /compact 终态

- \`${line('delivery.mjs','render(e,')}\`、\`${line('delivery.mjs','freezeWritten(ids)')}\`、\`${line('delivery.mjs','closeCards(ids)')}\`：前台结束、停止或 StopFailure 仍无 compactionTitle 时，卡片精确显示 **“压缩未完成，请查看终端”**，status=failed，写入 cardSnapshot，并携带 rawInput.compaction=true，使 bridge 不会因前台已结束而吞掉这个更新。
- 可选持久字段 compactionIncomplete（包括 slim 归档）保存该终态；迟到的 manual boundary 仍优先更新为已完成。同一工具 ID 不变。
- \`${line('delivery.mjs','replayEntry(e)')}\`：重放旧 B5a 已关闭而仍转圈的 compact snapshot 时，静默修正并保存失败终态。
- \`tests/r3/m5-5b-supplement.test.mjs\` 覆盖停止/一轮结束的实时与重放、迟到 boundary、旧卡重放修复及 StopFailure。原 B5a 上 I-1 红，最终 21 及完整单测绿；无 boundary 的 UI 场景在最终完整 UI 中执行。

### I-2：Esc 保护测试与变体

- \`tests/r3/m5-5b-esc.test.mjs\`：真实 bridge 子进程 + fake SDK。审批/提问/计划分别有 pending interaction 文件和权限文本帧，断言 Esc=0；另实测 busySeen=true 后再出现菜单，断言 Esc=0。权限文本场景包含挂起交互，按原有 bridge 双重接线保护；没有改产品保护代码。
- run 15-esc-baseline：B5a 4/4、退出 0；run 16-esc-mutant：仅在临时冻结副本删除 delivery.canCloseMenu 的 && !activity?.active?.busySeen，3 通过 / 1 失败、退出 1，失败名正是 busySeen 保护。原始 manifest 和 TAP 保留；\`logs/m5-5b-esc-mutation.json\` 存变体 SHA 与唯一改动；源码/快照均按所有权删除，清理证据 \`logs/m5-5b-esc-mutation-cleanup.json\`。

### M-1：真实 TUI compact 顺序

- \`tests/r3/fixtures/m5-5b-real-compact.json\` 从指定主记录 2793–2799 行取样并脱敏；保留 7 行顺序（含可忽略的 file-history-snapshot）：plain user /compact → compact_boundary → summary → caveat → user command-name → user stdout。原始 preTokens=460918、postTokens=37205，标题断言为“上下文已手动压缩（压缩前 460K tokens）”。正文、UUID、会话与时间均换占位；来源说明 \`logs/m5-5b-real-compact-origin.json\`。
- bridge 级断言同时核对 /compact 送达、唯一一张压缩卡完成、不输出 ctrl+o 那句。该成功路径在 B5a 已绿，最终继续绿。

## 5. 红绿、闸门与失败记录

所有实际测试均由 \`tests/support/run.mjs\` 执行冻结快照；每轮全新绝对 run-root。调用形式：

\`node tests/support/run.mjs --sut <绝对 snapshots/H/terminal-chat> --expected-tree-hash H --suite <suite> --profile <profile> --run-root <绝对 artifacts/runs/m5-5b-ID>\`

精确命令/cwd/treeHash 在每份 \`logs/m5-5b-ID.log\` 首行。最终批次入口 \`tests/m5-5b-final-gates.mjs ${hash}\`，只是串行委托统一 runner。hotfix-3k 的 M5_3K_SUT 由统一 runner 显式设置为该 B5b。native command list 始终由 runtime-guard 的 94 项桩提供，没有调用真实 Claude SDK。

| run | 对象 / suite / profile | 退出码 | pass / fail / skip | cleanup |
| --- | --- | --- | --- | --- |
${table}

- 最终新增断言同组红绿：run 20 B5a 为 6/17/0；run 21 B5b 为 23/0/0。B5a 预期保留的绿项是旧权限策略、M-1 成功路径、4 条 I-2；其余失败名及 TAP 上下文全部保留。
- 全部历史运行（包括失败和基础设施错误）汇总 \`logs/m5-5b-results.json\`；最终批次 \`logs/m5-5b-final-gates.json\`；完整失败名与上下文 \`logs/m5-5b-failure-contexts.json\`。没有排除失败 case，也没有把未知/零计数算通过。
- 01/03/09 是逐步补用例的 B5a 红灯；04 的唯一失败是测试把 /refresh 当立即完成 RPC，改为等待真实轮询后 05 绿。07 暴露长运行父卡淘汰；09-pre 暴露同毫秒无 UUID queue 身份碰撞；14-red-long 的长历史父卡反例在修正子记录预缓存顺序后通过。
- 06 在端口被 5a 验收 run m5-5a-review-03 占用时启动拒绝；07/08 虽然可执行其 fake SDK 单测，runner 的全局端口清理检查仍报失败，未算整轮通过。未结束/复用占用进程；等待后最终批次通过正常环境运行。
- 12 为中间候选的 all：停止外层调度以纳入补充 1 时，宿主同时回收了内层运行器，未产生最终 TAP/退出码/manifest，因此计数未知、判中断。按自有 marker/路径及无进程证明回收 work 目录，日志留 \`artifacts/runs/m5-5b-12/interrupted-evidence/\`，单独记录 \`logs/m5-5b-12-interrupted.json\`。不冒充通过；最终 B5b 的 all 只在 run 22 执行一次。
- 13-red-supp/14-red-long 的早期 I-2 busy 探针因 Windows --import 使用磁盘路径而非 file URL，在 harness 初始化阶段超时；修正为 pathToFileURL 后，B5a 上 I-2 4/4。该初始化错误未认作保护分支的有效红灯。
- UI 11/18 在子内容已存在 timeline 时，点击的是 badge 外层 View；19 的前两项已过，但重复点击分组时将组收起，读 DOM 超时。后续定位到静态客户端 ExpandableBadge 的真实 role=button/aria-expanded 头部，修正点击步骤；正文、同 ID、终态、JSON 回包、重放与无主线泄漏断言均保留。最终完整 UI 采用修正步骤，产品哈希一直为 B5b。每轮 manifest 保留其各自测试语料 SHA，未覆盖早期红证据。
- 第一次完整 UI（33）按 runner 原始口径为 117 通过 / 2 失败；5b 场景前两项检查已过，在工作卡 DOM 步骤中止。34 记录了决定性的 DOM：真实分组 BUTTON 没有 aria-expanded 属性，脚本误将已展开分组再次点闭。最终按实际子 badge/内联详情节点判断展开状态。35-ui-focus 为 6/6；36-ui-final 用修正步骤重跑完整原 22 个入口，未变产品字节、未删断言。两次完整/聚焦失败均留在结果和闸门表内。
- 新 case 已登记 cases.json、coverage-map.json；upgrade 静态差异白名单只新增 subagents.mjs、task-notifications.mjs 两个实际新增产品文件，真实升级/回退与字节断言不改。\`corpus-scope.mjs\` SHA256=${sha256(fs.readFileSync(path.join(m,'tests/support/corpus-scope.mjs')))}，与 B5a 一致。

## 6. 截图与结论

以下最终截图均由隔离 fake UI 完整 run 36-ui-final 产生：

${shots.map((p,i)=>'- '+p+' — '+['父 Agent 卡展开后含 Read 完成、thinking、最后回复，子内容没有变成主线消息。','总是允许同时列本机项目路径与用户全局配置路径，点击后 fake hook 原样回包。','无父 Agent/Task 的后台 Bash 通知单独成卡，queue/user 不重复。','自主续轮的工作状态卡可见；全局 ACP agent.status 仍 idle，见原始 facts。','刷新后父卡内容与通知稳定，无重复卡或子 assistant 泄漏。','没有 boundary 时 compact 卡以精确失败文案结束。'][i]+(fs.existsSync(path.join(m,p))?'':'（尚未生成）')).join('\n')}

${shots.slice(0,4).map((p,i)=>'!['+['Agent progress','Always allow storage scopes','Task notification','Autonomous working card'][i]+']('+p+')').join('\n\n')}

较早 run 19 的审批/子进度截图也已视觉检查：全局影响文案完整可读，Agent 工具详情确实包含子进度；最终图以上述 run 36-ui-final 为准。

## 7. 定位报告的补正与未确定项

- 报告指出的三个主要缺口均属实。reader 的告警点不是最终过滤点；除 user 非 human 过滤外，queue 不在 canonical 白名单也需一起补。
- 报告“最小改法”中筛选权限建议的建议不采用，理由见 2.2 的用户原样 echo 裁定与原生过滤差异。
- 单纯在主记录之后读子文件不足：已完成父卡在长历史内可被 300 项窗口淘汰，已加 bridge 历史反例并改为先缓存。此点为定位报告遗漏。
- 真实结构取样已读取本机主/子记录、meta，仅保留字段名/类型：\`logs/m5-5b-local-shapes.json\`。没有真实 PermissionRequest hook 日志可取；权限夹具依据已保存的官方钩子文档，不声称实测真 Claude。
- 真 Claude 当前版本 meta 创建的准确时机仍未实测（本单只准 fake）；实现通过缺 meta、迟到 meta、半行、身份不符覆盖该不确定性。

## 8. 差异、部署与回退

- 相对 B5a：${against5a.map(f=>'\`'+f+'\`').join('、')}。
- 相对线上旧基线 B3jk2（冻结 SHA ${B3}）：${against3.map(f=>'\`'+f+'\`').join('、')}。5a 单独上线不改变此历史差异口径。
- coordinator、vendor、commands、hook-server、hook-settings、hook 注册均与 B5a 字节相同；不需要更换 coordinator，也无用户级配置迁移。通过验收后部署完整 B5b 冻结树，并刷新/重建 bridge 以加载新模块。
- 唯一新的持久字段为 delivery 条目的可选 compactionIncomplete；cardSnapshot 使用现有格式。子进度和通知去重均由只读 transcript 重建，没有新增注册/权限配置或数据表。
- 回退到完整 B5a（或按既有流程回 B3jk2）即可，旧代码忽略新增可选字段。不要删现有 B5a 的 command-cache/local-command-output；本轮不改变其策略。建议按完整快照替换，避免旧 bridge 与新 delivery/module 混用。
- 上线后用户明确选择 userSettings 建议时，真实 Claude 会保存全局设置；这是产品按钮授权的预期效果，本轮测试没有执行该写入。

## 9. 收尾与审查交接

- **最终阻塞**：36-ui-final 的 5b 场景 6/6 全过，但 sol-reset-runtime.mjs:11 在 30 秒内没有观察到“新 runId + starting + recoveryRestart.status=pending”。该子入口退出 1、计数未知；runner 原始汇总为 tests=121 / pass=122 / fail=1 / skip=0，属于无效计数，严格判失败，没有归一化为通过。日志与状态提要见 logs/m5-5b-ui-reset-blocker.json。33 的同一 reset 在相同产品哈希上曾通过，但这不能证明是 B5a 可豁免基线问题；未作豁免。
- 追加根因只读调查可见新 fake 在屏障处等待约 27 秒，直到超时清理释放后才 ready；恢复 bridge 的 prompt/readiness 时序和原始 coordinator/registry 证据已保留。产品问题与夹具问题的归因尚未建立，没有修改未定位的重启链路，也没有盲目再跑完整 UI 取绿。
- 按任务单“明显超出预算先交回”的要求，本轮止于该阻塞。需要主会话接手 runtime-reset 屏障/恢复重启时序定位，必要时做 B5a 基线对照；确认修正后再跑有效的完整 UI。当前冻结物是候选，不能作为最终通过版本上线。
- 最终清理：${cleanup?'自起残留进程 '+cleanup.remainingOwnedCount+'；6960/18460 监听 '+cleanup.listenerCount+'；运行 work 临时目录 '+cleanup.remainingWorkDirectories?.length+'。':'最终串行回归结束后执行只读总审计；尚待记录。'} 证据 \`${cleanupFile}\`。故意失败的临时变体已删除；中间冻结快照、原始日志、截图为保留证据，不是运行临时目录。
- 主会话审查包：本报告、B5a diff、SHA 清单、最终 gate/每轮 manifest、红灯上下文、变体证明及截图。重点复核父卡 ID/重放去重、权限原样回包与全局范围、compact 迟到 boundary、ACP 工作卡与全局轮次的边界。本任务按约束未再派智能体。
- 已知限制：仅 fake Claude 验证；子进度为有界文本摘要且有落盘/轮询延迟；ACP 全局自主轮次不可用，已明确登记；真实 meta 创建时机未测。没有伪造 prompt，没有调用 Anthropic API，没有改线上安装或用户配置。
`;
fs.writeFileSync(path.join(m,'M5-5b-实施报告.md'),report);console.log(JSON.stringify({hash,complete,finalGates:gates.length,report:path.join(m,'M5-5b-实施报告.md')}));
