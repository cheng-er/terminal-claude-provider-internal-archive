import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',m=manifest(),read=n=>JSON.parse(fs.readFileSync(logs+'/m5-3r3-'+n+'.json','utf8').replace(/^\uFEFF/,'')),footer=n=>{const lines=fs.readFileSync(logs+'/m5-3r3-'+n+'.log','utf8').trim().split('\n'),first=JSON.parse(lines[0]),last=JSON.parse(lines.at(-1));assert.equal(first.treeHash,m.treeHash,n);assert.equal(first.cwd,import.meta.dirname,n);assert.equal(last.exit,0,n);assert.equal(last.codeChanged,false,n);return last;};
const a=footer('final-A'),b=footer('final-B');assert.equal(a.tests,227);assert.equal(a.pass,227);assert.equal(a.fail,0);assert.equal(a.skipped,0);assert.equal(b.pass,77);assert.equal(b.fail,0);assert.equal(b.skipped,0);
const cases=[['no-title',7],['extra',3],['manual-title',4],['legacy',7],['title-persist',2],['manual-persist',2]];for(const [name,count]of cases){footer(name);const r=read(name);assert(!r.error,name);assert.equal(r.checks.length,count,name);assert(r.checks.every(c=>typeof c==='string'||c.ok===true),name);}
for(const n of ['process-perf','final-start','web-start','isolation-first','title-reboot-cleanup','title-reboot-start','title-web-start','isolation-reboot','final-cleanup','health','title-rule-source'])footer(n);
const perf=read('process-perf');assert(!perf.error);assert.equal(perf.holders,4);assert(perf.maxPollMs<100);assert(perf.maxEventLoopDelayMs<150);assert.equal(perf.checks.length,3);
for(const n of ['first','reboot']){const r=read('isolation-'+n);assert.equal(r.treeHash,m.treeHash);assert.equal(r.forbiddenEvents,0);assert.equal(r.disabled.length,12);}
const audit=read('final-audit'),diff=read('stage-diff'),health=read('post-test-health'),rules=read('title-rule-source');assert.equal(audit.treeHash,m.treeHash);assert.equal(diff.after,m.treeHash);assert.equal(audit.onlineHash,'973af6ab85f3b063456ff10e63fe459349dffe4821dbdf350be3c83394926c56');assert(audit.syntax.every(r=>r.exit===0));assert.equal(health.listenerCount,0);assert.equal(health.remainingOwnedCount,0);
for(const name of ['web.stdout.log','web.stderr.log']){const f=logs+'/m5-3r3-'+name,body=fs.readFileSync(f,'utf8');if(!body.startsWith('{"treeHash"'))fs.writeFileSync(f,JSON.stringify({treeHash:m.treeHash,cwd:import.meta.dirname})+'\n'+body);}
const changed={added:diff.added.map(r=>r.path),modified:diff.modified.map(r=>r.path),tests:['upgrade.test.mjs','m5-3r2-fixes.test.mjs',...fs.readdirSync(import.meta.dirname).filter(n=>n.startsWith('m5-3r3-')).sort()]};fs.writeFileSync(logs+'/m5-3r3-changed-files.json',JSON.stringify(changed,null,2));
const report=root+'/M5-3-实施报告.md';assert(!fs.readFileSync(report,'utf8').includes('\n## 返工 3\n'));
const text=`

## 返工 3

依据：\`M5-3-返工3.md\` 与只读 \`review/复验报告-M5-3-r2.txt\`。本轮处理 P-1～P-3；N-1～N-3 与监听后回收行为保留。只用假 Claude，端口仅 6960/18460；未读写 D:\\Obsidian，未修改线上源码/状态、用户配置、review/probe，未调用其他 AI 或模型服务。未执行上线。

### 修前复现与修后结果

| 项目 | 修改前证据 | 最终行为与验证 |
| --- | --- | --- |
| P-1 Important：无创建标题时被永久锁定 | 本轮 \`m5-3r3-red.log\` 的 initialPrompt、先建空对话两条测试，当前首消息临时标题都被错误保留，未变成 AI title；迁移测试仍 manual=true。共 3 条 P-1 红灯。复验 r2 的 T2/T5 提供相同服务端真实路径证据。 | TitleSync 在 lastAuto 为空时接受空标题、metadata.title、以及原生时间线首条用户消息计算出的临时标题。成功自动设置后仅 current===lastAuto 才继续；不同就持久化 manual=true。迁移仅清除 defaultTitle===null、manual===true、lastAuto 为空的 P-1 状态，保留其他手动锁。bridge 每次有效绑定时创建并等待 TitleSync.ready，因此回放前即迁移。相同 current/title 不重复调用 updateAgent，并建立 lastAuto 归属。 |
| P-1 隔离复验 | 修前红灯均为行为断言失败，没有缺模块/搭建错误。 | 两种新建方式实际均 metadata.title=null；先看到原生临时标题，再成功变成 AI 标题，Paseo 原生标签可见；随后手动改名保持。空对话场景注入旧 P-1 状态，/restart-terminal 后确认 manual=false，再取得 AI 标题。\`m5-3r3-no-title.json\` 共 7/7。原手动标题/回放及两类 daemon 重启持久化场景全部通过。 |
| P-2：同步创建时间查询阻塞 | 本轮红灯测试确认原 processCreated 返回字符串而非 Promise；一次自身 PID 查询同步耗时约 184.91ms。复验 r2 实测单次 169～217ms、4 owner 最大阻塞 527ms。 | process-created.mjs 改用异步 execFile；每个 PID 的首次查询 Promise、成功值、失败值都缓存。轮询只调用 kill(pid,0)，不按秒再次启动 PowerShell；观察到 ESRCH 后删除身份缓存。HookInteractions 构造启动异步身份读取，不等待查询即可构造/监听，写 pending 行前 await ready，把成功取得的创建时间写入 owner。4 个实际 Node 持有方、4 条 pending 邮箱行运行 3 秒，共 ${perf.samples} 次轮询，最长 ${perf.maxPollMs.toFixed(3)}ms；10ms 定时器最大延迟 ${perf.maxEventLoopDelayMs.toFixed(3)}ms、p95 ${perf.p95EventLoopDelayMs.toFixed(3)}ms。该性能场景直接运行生产 interactionRows，不是 4 张原生 UI 卡片。 |
| P-3：查询失败中断 refresh | 复验 r2 已实测权限不足/系统 PID 查询抛错、失败不缓存，refresh 在卡片轮询处提前结束。 | 创建时间查询失败保存 unknown(null)，只记一条带 PID/错误码日志，按活进程处理；kill 的非 ESRCH 错误也只记一次、按活处理，靠原期限兜底。失败不重新查询、不向刷新传播错误。单测验证 6 次后续工作仍执行、查询和日志各 1 次；另启绝对路径 Node 子进程并置空 PATH，使真实 powershell.exe 调用 ENOENT，HookInteractions 启动成功；生产 InteractionBridge.poll 后继续 TranscriptReader.poll 共 3 轮，读取 3 条新增记录，审批只发 1 次，日志 1 条。此项是生产刷新所用组件链的故障注入，没有把缺 PowerShell 环境施加到整套 UI daemon。 |
| PID 复用/死亡回归 | 前轮同步查询可比较创建身份，本轮不能因异步化丢掉该能力。 | 查询未完成或失败时暂按活；首次异步比对发现创建身份不同则失效；kill 观察到退出时立即判失效并清缓存，随后同 PID 再出现会重查。测试用可控 OS 边界替身模拟“旧身份→ESRCH→同 PID 新身份”，新查询后旧 owner 失效；前轮同 PID 错误创建身份测试也通过。没有强迫 Windows 实际复用指定 PID。 |

### 临时标题规则出处与纯函数比对

- \`probe/source/node_modules/@getpaseo/server/dist/server/server/agent/create-agent-title.js:3\` 的 deriveInitialAgentTitle：首个 trim 后非空行 → 连续空白合并成一个空格 → slice(0, min(60, MAX_EXPLICIT_AGENT_TITLE_CHARS)) → trim；slice 按 JavaScript UTF-16 code unit，保持原生口径。resolveCreateAgentTitles 在 :19 使用该规则，显式 configTitle 优先。
- 调用点：\`probe/source/node_modules/@getpaseo/server/dist/server/server/session.js:3229\` 用 initialPrompt 新建；同文件 :6292 的 prepareAgentMessage 对无标题、无历史首消息的对话调用同规则并 setTitle。
- 原文件依赖 \`@getpaseo/protocol/agent-title-limits\` 包别名，未作为新 vendor 模块直接复制；在 \`provisional-title.mjs\` 按规则重写成小型纯函数，复用已有 vendor 协议常量（当前为 200，故实际截取 60）。无 provider、SDK query、进程或 API 逻辑进入该函数；本轮 vendor 无改动。
- A 中的纯函数比对直接加载只读原函数（仅把包别名绑定至已有同版 vendor 常量），11 组输入逐项一致：空/null/undefined、多行、空白、60 字符边界、中文、emoji 等。运行来源及 SHA-256 见 \`logs/m5-3r3-title-rule-source.json\`；原规则源 SHA-256 为 \`${rules.facts[0].sha256}\`。采用已查明规则，没有启用“首次所见标题作基线”的退路，因此没有该退路所述的必然覆盖一次风险。

### 最终测试表

所有命令经 \`m5-3r3-run.mjs\` 包装，日志首行 treeHash/cwd，尾行 exit/codeChanged；本轮最终代码期间均 codeChanged=false。A/B 完整参数在各日志第 2 行。

| 命令（tests/r3） | exit | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 命令 A：前轮完整 218 项 + m5-3r3-fixes.test.mjs 9 项，含所有既有新测试与 stage3a | 0 | 227 | 0 | 0 |
| 命令 B：原 13 份 regression | 0 | 77 | 0 | 0 |
| node m5-3r3-no-title.mjs：两种无标题建法、迁移、手动标题 | 0 | 7 | 0 | 0 |
| node m5-3r3-ui-extra.mjs：r2-ui-extra 的本轮副本 | 0 | 3 | 0 | 0 |
| node m5-3r3-manual-title.mjs：r2-manual-title 的本轮副本 | 0 | 4 | 0 | 0 |
| node m5-3r3-title-persist.mjs：r2-title-persist 的本轮副本 | 0 | 2 | 0 | 0 |
| node m5-3r3-manual-persist.mjs：r2-manual-persist 的本轮副本 | 0 | 2 | 0 | 0 |
| node m5-3r3-rv-legacy.mjs：rv-legacy 的本轮副本 | 0 | 7 | 0 | 0 |
| node m5-3r3-process-perf.mjs：4 owner 响应性 3 条断言 | 0 | 3 | 0 | 0 |
| 两次 start.ps1 -PreserveConfig 与 isolation first/reboot 断言 | 0 | 两次安全启动 | 0 | 不适用 |
| m5-3r3-audit.mjs | 0 | 31 份变更 mjs 语法；线上哈希一致 | 0 | 不适用 |
| m5-3r3-cleanup.ps1 + m5-3r3-health.ps1 | 0 | 监听 0；自启残留 0 | 0 | 不适用 |

隔离功能场景合计 **25/25**；性能断言另计 **3/3**。非 TAP 包装器的 tests/pass=-1 只表示没有 TAP 计数，上表功能数来自独立 JSON 的逐项断言，不当作零测试通过。原红灯日志 \`m5-3r3-red.log\` 为 0/4，随后针对性 21/21，最终完整 A 已覆盖全部新增 9 项。没有以旧树通过日志充作最终结果。

两次启动均禁用 12 个内置 provider、插件、usage；\`m5-3r3-isolation-first.json\`、\`m5-3r3-isolation-reboot.json\` 中禁止的 Claude provider / 插件 / OpenCode 启动事件均为 0。截图在 \`tests/r3/shots/m5-3r3/\`，已目视核对 \`r3-no-title-initialPrompt.png\` 的原生自动标题标签，并由 SDK/DOM 检查完整标题。

### 最终树、文件和边界

- ${m.files} 个文件；treeHash：\`${m.treeHash}\`；已更新 \`logs/m5-3-final-code-sha256.json\`。
- 本轮前树 \`${diff.before}\` 保存在 \`m5-3r3-before-code-sha256.json\`；线上基线仍 \`${audit.onlineHash}\`，只读校验未变。
- 本轮 stage 新增 1：${changed.added.map(n=>'\`'+n+'\`').join('、')}；修改 5：${changed.modified.map(n=>'\`'+n+'\`').join('、')}；无删除、无 vendor 改动。
- 测试基础修改：\`upgrade.test.mjs\` 增加新纯函数文件清单；\`m5-3r2-fixes.test.mjs\` 的创建身份断言先 await holder.ready，保持原验证含义。新增测试、测量、隔离副本、包装器和报告生成器都在 \`tests/r3/m5-3r3-*\`，清单见 \`logs/m5-3r3-changed-files.json\`；代码逐文件 SHA-256 差异见 \`logs/m5-3r3-stage-diff.json\`。
- 其余写入仅隔离 fixture/logs/shots、paseo-home-r4、本报告追加和本轮日志；未改用户级设置，无新增配置批准项，沿用前节两阶段上线清单。
- 最终收尾复查：${health.at}，6960/18460 listenerCount=0，remainingOwnedCount=0；\`m5-3r3-post-test-health.json\` 已检查本轮 holder/query-failure 测试进程。本轮 4 个 holder 经私有 stdin 正常退出，未按 PID 强杀；服务收尾沿用自有路径、PID/创建时间核验和隔离 home 生命周期关闭。

### 已知风险与交回事项

1. 按本次裁定，已观察到手动改名并锁定后，即使改回默认标题也不恢复自动命名。P-1 旧状态只在对应 agent bridge 有效绑定初始化时迁移；未打开的 agent 状态留待其下次绑定，不扫描修改其他对话文件。
2. 按 PID 长期缓存的边界：首次身份不符、以及 kill 已观察到退出后的 PID 复用均已覆盖。若 PID 在两次轮询之间退出并立刻复用、检查方没有观察到 ESRCH，也没有重新启动，单靠 kill(0)+一次身份缓存不能再发现该窗口，旧卡片仍受期限限制。本轮未增加周期 PowerShell 查询以违背“只查一次”的裁定。
3. 查询失败或尚未完成时暂按活；失败结果缓存到观察到该 PID 退出或检查方换代，不在卡片存续期间反复探测。身份不可查时由既有期限兜底，这是 P-3 裁定的行为。
4. 仍只用假 Claude：真 CLI 钩子去重、Notification 时机、传统终端最长 1795 秒等待期间的原生界面体验未验证。晚到流首块前缀匹配风险沿用此前裁定，不改。此前 /take-over、图片、fast mode 的范围裁定未扩展。
5. 交主会话独立复验和上线决定；本轮未执行部署。
`;
fs.appendFileSync(report,text);fs.writeFileSync(logs+'/m5-3r3-delivery-check.json',JSON.stringify({treeHash:m.treeHash,unitA:a,unitB:b,uiChecks:25,performanceChecks:3,health,report},null,2));console.log(JSON.stringify({report,treeHash:m.treeHash,unitA:a.pass,unitB:b.pass,uiChecks:25,performanceChecks:3}));
