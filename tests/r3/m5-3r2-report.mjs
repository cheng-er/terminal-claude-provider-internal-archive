import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',m=manifest(),read=name=>JSON.parse(fs.readFileSync(logs+'/m5-3r2-'+name+'.json','utf8').replace(/^\uFEFF/,''));
const audit=read('final-audit'),diff=read('stage-diff');assert.equal(audit.treeHash,m.treeHash);assert.equal(diff.after,m.treeHash);assert.equal(audit.onlineHash,'973af6ab85f3b063456ff10e63fe459349dffe4821dbdf350be3c83394926c56');assert(audit.syntax.every(r=>r.exit===0));
const footer=name=>{const lines=fs.readFileSync(logs+'/m5-3r2-'+name+'.log','utf8').trim().split('\n'),first=JSON.parse(lines[0]),last=JSON.parse(lines.at(-1));assert.equal(first.treeHash,m.treeHash,name);assert.equal(first.cwd,import.meta.dirname,name);assert.equal(last.exit,0,name);assert.equal(last.codeChanged,false,name);return last;};
const a=footer('final-A'),b=footer('final-B');assert.equal(a.pass,218);assert.equal(a.fail,0);assert.equal(a.skipped,0);assert.equal(b.pass,77);assert.equal(b.fail,0);assert.equal(b.skipped,0);
const scenarios=[['e2e',12],['legacy',7],['extra',3],['manual-title',4],['title-persist',2],['manual-persist',2]];for(const [name,n] of scenarios){footer(name);const row=read(name);assert(!row.error,name);assert.equal(row.checks.length,n,name);assert(row.checks.every(r=>typeof r==='string'||r.ok===true),name);}
for(const name of ['final-start','web-start','setup','isolation-first','title-reboot-cleanup','title-reboot-start','title-web-start','isolation-reboot','final-cleanup','health'])footer(name);
for(const name of ['first','reboot']){const row=read('isolation-'+name);assert.equal(row.treeHash,m.treeHash);assert.equal(row.forbiddenEvents,0);assert.equal(row.disabled.length,12);}
const health=read('post-test-health');assert.equal(health.listenerCount,0);assert.equal(health.remainingOwnedCount,0);
for(const name of ['web.stdout.log','web.stderr.log']){const f=logs+'/m5-3r2-'+name,body=fs.readFileSync(f,'utf8');if(!body.startsWith('{"treeHash"'))fs.writeFileSync(f,JSON.stringify({treeHash:m.treeHash,cwd:import.meta.dirname})+'\n'+body);}
const changed=[...diff.added.map(r=>r.path+'（新增）'),...diff.modified.map(r=>r.path)],testFiles=fs.readdirSync(import.meta.dirname).filter(n=>n.startsWith('m5-3r2-')).sort();
fs.writeFileSync(logs+'/m5-3r2-changed-files.json',JSON.stringify({stage:changed,tests:['r2-hook-web.mjs','upgrade.test.mjs',...testFiles],outputs:'m5/logs/m5-3r2-*; tests/r3 fixture/logs/shots; paseo-home-r4; M5-3-实施报告.md append only; m5-3-final-code-sha256.json'},null,2));
const report=root+'/M5-3-实施报告.md';assert(!fs.readFileSync(report,'utf8').includes('\n## 返工 2\n'));
const text=`

## 返工 2

依据：\`M5-3-返工2.md\`、只读复验报告 \`review/复验报告-M5-3-r1.txt\`。本节覆盖 N-1、N-2、N-3 和监听时序。未部署线上；未读写 D:\\Obsidian，未启动真 Claude、调用模型服务或修改用户级配置。仅使用隔离 6960/18460 与假 Claude，未触碰 16868/6962/6963。

### 修复与前后证据

| 项目 | 修改前复现 | 最终结果与实现 |
| --- | --- | --- |
| N-1 Important：用户标题被覆盖 | 复验 r1 隔离 R3 已证实：手动改名后 /restart-terminal，旧 ai-title 把标题改回。原 reader 还丢弃 custom-title。本轮 red 日志的标题归属测试在旧树缺少新模块，custom-title 测试实败。 | 新增 title-sync.mjs，按 agent 原子保存 titles/<agentId>.json：defaultTitle 来自原始 persistence.metadata.title，lastAuto 是上次成功自动设置的值；仅当前标题为默认或 lastAuto 时改名。发现不同标题就持久化 manual=true，后续新标题及重新绑定均不写。相同标题不调用改名 API。reader 接收 custom-title，TranscriptExtras 按 custom-title > ai-title 选择，后续 ai-title 不降级。单测验证重新实例化、相同标题不重复写、手动锁不可恢复；隔离验证新 ai-title、/restart-terminal 回放与完整 daemon 重启后均保留用户标题。 |
| N-1 的 SDK 返回值 | 隔离新场景暴露旧代码把成功返回 void 的 updateAgent 当成对象读取 .accepted。title-sdk-red.log：2 项中 1 败，错误为 Cannot read properties of undefined (reading 'accepted')。此前看到改名生效，不能证明 lastAuto 成功保存。 | 按 vendor SDK 的实际契约，await updateAgent；拒绝由 SDK 抛错，成功后才保存归属。单测替身也返回 void，最终隔离确认 lastAuto=r2 AI first、manual=true。此后重新跑了完整 A/B 和本单要求的所有界面场景；intermediate-* 为修正前证据，不作为最终通过记录。 |
| N-2 Minor：心跳迟到误判 | red.log 中停 heartbeat 并把 owner 文件 mtime 回拨 60 秒，活进程的卡片被误取消。 | 移除 mtime 和 owner 文件存在性判死；process.kill 验证进程是否存在，再用进程创建时间核对身份（Windows .NET Process.StartTime UTC ticks）。只以进程不存在、创建身份不同、或原有期限到达失效；心跳保留诊断。补测：心跳年龄 60 秒仍 pending；删除心跳文件仍有效；同 PID 创建身份不符则失效。这里 60 秒是停定时器后设置旧 mtime 的确定性模拟，没有空等 60 秒，也未实测系统睡眠。 |
| N-3 Minor：默认部署空分组差异 | red.log 的合成 settings 有 MessageDisplay/Stop/StopFailure 空 hooks 分组，新旧 settings 字节不同。 | 未启用交互钩子时恢复线上过滤表达式，包含带 matcher 的空分组；已启用交互钩子的自有分组处理保留。对同一份合成 settings 分别执行只读线上 planDeploy 与 stage planDeploy，3 组输入的 settings/config/runtime 输出均逐字节相等。为比较同一安装目标，测试副本仅把线上模块的 import.meta.dirname 绑定为 stage 安装目录；线上文件始终只读。原显式启用、幂等、保留 attention.sh 与回滚测试均在 A/B 中通过。 |
| 新代监听/回收时序 | red.log 中 18460 已被占用，新监听返回 EADDRINUSE，但前代 pending 行已被构造函数提前取消。 | startHookServer 以 recover:false 构造 owner，listen 成功后 activate 回收；失败仅清理本代 owner。coordinator 的 recoverInteractions 也移至监听之后。补测失败时前代卡片文件逐字节不变、成功监听后前代才失效；隔离 extra 再证实持有方退出后撤卡、同 run 排队消息继续投递。 |

### 最终测试表

全部最终命令日志首行均有 treeHash/cwd，尾行 exit/codeChanged。最终树没有在命令期间变化。完整 A/B 参数分别见 \`logs/m5-3r2-final-A.log\`、\`logs/m5-3r2-final-B.log\` 第二行。

| 命令（均在 tests/r3，由 m5-3r2-run.mjs 包装） | 退出码 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 命令 A：返工 1 的全部 29 文件 + stage3a/*.test.mjs + m5-3r2-fixes.test.mjs | 0 | 218 | 0 | 0 |
| 命令 B：原 13 份 regression 测试 | 0 | 77 | 0 | 0 |
| node m5-3r2-rv-e2e.mjs（rv-e2e 的本轮输出副本） | 0 | 12 | 0 | 0 |
| node m5-3r2-rv-legacy.mjs（rv-legacy 的本轮输出副本） | 0 | 7 | 0 | 0 |
| node m5-3r2-ui-extra.mjs（m5-3r1-ui-extra 的本轮输出副本） | 0 | 3 | 0 | 0 |
| node m5-3r2-manual-title.mjs | 0 | 4 | 0 | 0 |
| node m5-3r2-title-persist.mjs（m5-3r1-title-persist 的本轮输出副本） | 0 | 2 | 0 | 0 |
| node m5-3r2-manual-persist.mjs | 0 | 2 | 0 | 0 |
| start.ps1 -PreserveConfig 两次 + isolation first/reboot 日志断言 | 0 | 两次启动均安全 | 0 | 不适用 |
| m5-3r2-audit.mjs：全部变更 mjs 语法检查、线上只读哈希比对 | 0 | 30 份语法；线上哈希未变 | 0 | 不适用 |
| m5-3r2-cleanup.ps1 + m5-3r2-health.ps1 | 0 | 监听 0；自启残留 0 | 0 | 不适用 |

界面/进程场景合计 **30/30**。非 TAP 脚本的包装器 tests/pass=-1，仅表示没有 TAP 计数；上述数字来自逐项断言通过的独立 JSON，不把 -1 或零测试当作通过。新增单测 7 项全在 A 中执行。原始红灯 \`m5-3r2-red.log\` 为 0/5，首次 A 因升级文件清单未加入两个新模块而为 217/218（\`m5-3r2-A-first.log\`）；更新清单后通过。SDK 返回值修正后的最终 A/B 与全部上述场景均使用下列最终哈希。

隔离证据：\`logs/m5-3r2-isolation-first.json\`、\`logs/m5-3r2-isolation-reboot.json\`；两次启动均禁用 12 个内置 provider、插件和 usage，日志的真 Claude/provider/plugin/OpenCode 启动事件为 0。每轮启动脚本检查新日志，分别保留安全断言。截图在 \`tests/r3/shots/m5-3r2/\`；已目视核对 \`r2-manual-title-preserved.png\` 的用户标题标签，并由 SDK/DOM 核验完整标题。两个 persist 场景分别在首次重新打开前核对持久化标题，再核对原生标签。

### 最终树与本轮文件

- ${m.files} 个文件，treeHash：\`${m.treeHash}\`。
- 更新清单：\`logs/m5-3-final-code-sha256.json\`；本轮前快照：\`logs/m5-3r2-before-code-sha256.json\`（${diff.before}）。
- 线上基线只读核对仍为 \`${audit.onlineHash}\`。vendor 本轮无改动，无新增规则或依赖。
- stage 本轮新增 2、修改 8、删除 0：${changed.map(x=>'\`'+x+'\`').join('、')}。
- 测试基础文件修改：\`tests/r3/upgrade.test.mjs\` 更新新增文件清单；\`tests/r3/r2-hook-web.mjs\` 与生产监听后 activate 时序一致。新增测试/包装器/隔离场景均为 \`tests/r3/m5-3r2-*\`；完整清单见 \`logs/m5-3r2-changed-files.json\`，代码逐文件哈希差异见 \`logs/m5-3r2-stage-diff.json\`。仅隔离 fixture/logs/shots 与 paseo-home-r4 生成运行数据。
- 上线需改配置清单：本轮无新增，沿用前节既有两阶段清单；本轮未改任何用户级设置、线上源码或线上状态。review/probe 只读。
- 收尾复查时间：${health.at}；\`m5-3r2-post-test-health.json\` 中 6960/18460 listenerCount=0、remainingOwnedCount=0。结束进程前均核对本轮路径、PID、创建时间，daemon 通过自有 home 的生命周期关闭。

### 已知风险与交回事项

1. 按返工单第 5 项接受，不改：transcript 先到时，晚到流仅用首块 delta 做前缀匹配；极短首块理论上可能匹配到别条缓存记录而不直播该段，但不重复、不丢失。真实回放未见，沿用前轮证据，本轮未扩展重放范围。
2. 只用假 Claude；真 CLI HTTP 钩子去重、Notification 触发及传统可见终端挂起最长 1795 秒期间的原生交互体验，仍未验证。B-11 图片、B-13 fast mode、/take-over 的前节范围裁定未改变。
3. 进程创建身份查询有最多 1 秒缓存，用于限制 OS 查询开销，只延迟识别 PID 复用，不以缓存/心跳年龄判失效。Windows 路径已运行验证；旧版没有创建身份的行仍按 PID/期限处理，新 owner 监听成功时会回收旧代行。
4. 请主会话进行独立复验并决定上线；本轮交付代码和证据，没有执行部署或配置批准动作。
`;
fs.appendFileSync(report,text);fs.writeFileSync(logs+'/m5-3r2-delivery-check.json',JSON.stringify({treeHash:m.treeHash,unitA:a,unitB:b,scenarioChecks:30,health,report},null,2));console.log(JSON.stringify({report,treeHash:m.treeHash,unitA:a.pass,unitB:b.pass,scenarioChecks:30}));
