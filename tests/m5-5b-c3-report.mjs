import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {sha256} from './support/manifest.mjs';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),proof=read('logs/m5-5b-c3-convergence.json');assert(proof.complete,proof.errors.join('\n'));
const report='M5-5b-实施报告.md',before=fs.readFileSync(report),prefix=proof.reportPrefix;assert.equal(before.length,prefix.bytes);assert.equal(sha256(before),prefix.sha256);
const table=proof.gate.records.map(r=>`| ${r.id} | ${r.suite} / ${r.profile} | ${r.exitCode} | ${r.counts.tests}/${r.counts.pass}/${r.counts.fail}/${r.counts.skip} | ${r.validation.ok} / ${r.cleanup} |`).join('\n');
const hash=proof.treeHash,dir='artifacts/runs/m5-5b-c3-ui/evidence',shots=proof.choice.screenshots.map(s=>`- ${s.count} 条、${s.width}px：[截图](${s.file})；按钮边界 right=${s.rect.right.toFixed(2)}，是否完全在视口内=${s.fullyInsideViewport}。`).join('\n');
const text=`

## 11. 续 2

### 11.1 最新交付结果与冻结

**DONE_WITH_CONCERNS：交出闸门有效的 B5b。** 本节为最新交付结论；第 1～10 节保留各轮历史状态和失败证据，前文未删改。

- 开工 stage 核对等于 c2：8227b0f95a0f282adf30407996601a3d755e8e322d80db5b060e8bed1653df92。
- 本轮只冻结一次：**${hash}**，269 文件。stage、冻结副本及所有最终闸门前后哈希一致。
- 快照：artifacts/snapshots/${hash}/terminal-chat/；逐文件清单：logs/m5-5b-final-code-sha256.json；机器证明：logs/m5-5b-c3-convergence.json；交付索引：logs/m5-5b-freeze.json。
- 续 1 的 reset 定性及夹具修正沿用，不重做发生率实验；本轮最终 UI 再验证原 pending 三条件、屏障先后、epochs=[1,2]、零 /exit，证据见 convergence.operations。

### 11.2 F2 选择做法 A：桌面长按钮会溢出

先在 c2 隔离 UI 实测一张真实审批卡。只在本轮 run-root 的测试邮箱生成不同按钮文字，未改冻结产品、vendor 或真实配置。1 条和 3 条规则各测桌面 1440px 与窄屏 390px，实际 DOM 布局、computedStyle 和四张截图一并保存：

${shots}

截图逐张人工查看：窄屏能自动换行，但桌面 3 条规则按钮延伸到视口外，第三条规则及全局配置路径被裁掉。因此不能采用做法 B。诊断 4/4、exit=0、cleanup=true；索引 logs/m5-5b-c3-f2-choice.json。最初 probe 因夹具用了不存在的 reject_once DOM 选择器在两张截图后失败；仅改为点击实际可见“拒绝”按钮再补齐，原失败 manifest 保留，未计入发布闸门。

做法 A 的产品修改仅两文件：

- stage/terminal-chat/interactions.mjs:36：仅对含 allow_always 的 pending 请求，在审批 RPC 之前发同一 toolCallId 的 tool_call_update，刷新原生优先读取的缓存快照。沿用既有 sent 去重，不创建第二张卡或第二次审批。
- stage/terminal-chat/permission.mjs:29：规则预览保留原始输入；命令追加可读的 $ echo safe 形式。含规则时用通用正文，原命令、文件路径及 Edit 的原/新内容仍在正文；ExitPlanMode 的原计划正文也保留。全部规则及每条存储位置逐行展示；按钮仍为“总是允许（见上方 N 条规则）”，选项 ID 和回包不变。
- 原生依据仍为任务指定 scratchpad 的 acp-agent.js:1750（已有缓存优先）、:2866–2885（审批 detail 取快照）；claude-agent.js:755–767、:4288–4293（原生 normalizePermissionUpdates 过滤）。未修改这些原生文件。
- 过滤沿用补充 2：只保留合法 addRules/replaceRules/removeRules，过滤为空隐藏按钮；允许一次、拒绝、到期、终端优先和迟答防护保持原逻辑。测试只检查 fake hook JSON，不写任何真实 settings.json。

实际 UI 在点击前检查 document.body.innerText 和映射后的 detail；四条规则覆盖 localSettings、userSettings、session、projectSettings，明确显示“所有项目，写入全局配置 ~/.claude/settings.json”，同时断言 $ echo safe。桌面与窄屏截图：[桌面](${dir}/shots/m5-5b-always-allow.png)、[窄屏](${dir}/shots/m5-5b-always-allow-narrow.png)。整个审批过程仍只有一张同 ID 工具卡，fake 回包逐条等于过滤后的规则数组。

正文沿用客户端现有的可滚动文本区。桌面截图处于末端，四条规则及位置完整显示；窄屏截图处于起始位置，显示 $ echo safe 与原始输入，其余规则需在正文区内向下滚动。这里没有声称命令与全部规则同时容纳在一个窄屏单屏内；完整 DOM 文本断言与截图复核分别记录于 UI evidence 和 logs/m5-5b-c3-visual-review.json。

### 11.3 红绿证据与登记

先补五个真实 bridge 子进程／邮箱／ACP RPC 集成反例，纳入统一 runner 的 unit 入口：tests/r3/m5-5b-c3.test.mjs:14（已有 Bash/Read/Edit 快照）、:19（无重复卡）、:22（无第二次审批）、:25（缺缓存）、:28（到期及终端抢答后迟答）。登记在 tests/cases.json 和 tests/coverage-map.json。

- c2 红：artifacts/runs/m5-5b-c3-red/manifest.json，exit=1，5/1/4/0；四个缓存刷新反例失败，原迟答保护通过；cleanup=true。
- 新 B5b 绿：artifacts/runs/m5-5b-c3-c3-green/manifest.json，exit=0，5/5/0/0；cleanup=true。Bash/Read/Edit 三种原输入与规则正文均检查。
- 两侧新增测试原始文件 SHA256 相同：${proof.red.sourceSha256}。红后加强了完整 UI 的四位置／原命令 DOM 断言，故整库 testHash 与红侧不同；反例源未改，不声称两次整库 hash 相同。下表最终 15 项使用同一最终 testHash 和 fixtureHash。
- 此前 c0→c2 的 F1/F2/F5 红绿证据全部保留；本轮补充 2 专项再次 11/11。

### 11.4 5a 本地命令输出重放重复：限定路径，仍登记未决

只分析保留的 c1-ui-final timeline、DOM、bridge 日志、local-command-output 缓存与源码，没有为该问题启动概率复跑。专用证据及排除表：logs/m5-5b-c3-duplicate-evidence.json。

同一 local-output:3b98852d-dc8f-45a5-a97c-97744112936a 的 markdown 正文长 71：原 bridge pid=13560 在 17:02:20.511Z 首次发出；刷新 bridge pid=35224 在 17:02:27.608Z 重放，然后 .609Z arm、.624Z ready-reconciled（replay=15、missing=11）、.625Z 再发相同 ID 和长度。SDK timeline 对应 .619Z(seq=5) 和 .630Z(seq=12) 两份完整同文记录。

已排除仅 DOM 重绘、两个 local-output 身份、plain/markdown 两种格式重复：缓存只有一个冻结的 markdown choice，timeline 本身确有两个同 ID 条目。源码 bridge.mjs:77–78、:101、:208 的格式选择／单绑定去重与 readiness.mjs:26–53、:83–94 的补齐路径吻合，第二次发送来自 missingReplay 补齐。

**尚缺决定安全修法的证据**：当次 observation.timeline() 实际返回的条目未记录，也没有原生 load/history 接收与 timeline 提交的逐事件日志。无法在保留证据内分辨查询旧快照与原生加载投影提交顺序，不能把假定的原生提交契约写成“确定性根因测试”。本项止于定位补发路径，未改 readiness 或 5a 行为，未宣称解决。后续需一次带上述查询结果及提交日志的定点采集；由主会话另行安排。当前新 B5b 完整 UI 的 5a 入口按原断言通过 5/5，不视为历史偶发已消失。

### 11.5 最终闸门（统一冻结物、各新 run-root、每项一次）

| run 后缀 | suite / profile | 退出码 | 总数/过/失败/跳过 | 汇总有效 / 清理 |
|---|---|---:|---|---|
${table}

完整 UI 一次，22 个入口全部执行，123/123/0/0，汇总有效；5a=5/5，5b=6/6。没有排除用例、放宽断言、归一化失败计数或用历史通过顶替本轮闸门。原生命令清单只用 94 条桩，M5_3K_SUT 指向本轮快照；所有环境均 fake-only。详细命令、起止时间、退出码、失败名和清理证据见 logs/m5-5b-c3-final-gates.json 及各 manifest。

### 11.6 差异、部署与收尾

- 相对 B5a 共 9 文件：${proof.differences.B5a.join('、')}。累计 diff：logs/m5-5b-vs-B5a.diff，另存 logs/m5-5b-c3-vs-B5a.diff。
- 相对 c0 共 5 文件：${proof.differences.c0.join('、')}；diff：logs/m5-5b-c3-vs-c0.diff。相对 c2 仅 interactions.mjs、permission.mjs，见 logs/m5-5b-c3-vs-c2.diff。历史 c0/c2 diff、冻结索引和失败证据保留。
- 相对历史 B3jk2 的差异清单也在 logs/m5-5b-differences.json 更新，包含新增的 interactions.mjs；第 8 节为当时的历史清单。
- 部署说明更新为：主会话验收后部署本节 hash 的完整冻结树，并刷新／重建 bridge 加载新增的 interactions 逻辑。coordinator、managed-owner、managed-bridge、vendor、commands、hook-server、hook-settings 和真实 settings 均未改，无配置迁移。本任务没有上线、没有触碰生产 daemon16868。
- 仅 fake 验证；F3/F4/F6、ACP 自主轮次全局状态能力限制及本节 5a 重放未决继续登记。它们未被包装成“已修复”。
- 收尾只读审计：自有残留进程 0、6960/18460 监听 0、work 临时目录 0、变异快照 0；logs/m5-5b-final-cleanup.json。前文完整 ${prefix.bytes} 字节 SHA256=${prefix.sha256} 保持不变。
`;
fs.appendFileSync(report,text);assert.equal(sha256(fs.readFileSync(report).subarray(0,prefix.bytes)),prefix.sha256);
const freeze={label:'B5b',status:proof.status,treeHash:hash,files:269,snapshot:proof.snapshot,stageMatchesSnapshot:true,finalGatePassed:true,readyForDeployment:true,deploymentApplied:false,fullUi:{manifest:'artifacts/runs/m5-5b-c3-ui/manifest.json',counts:{tests:123,pass:123,fail:0,skip:0},valid:true},report:path.resolve(report),sha256Manifest:path.resolve('logs/m5-5b-final-code-sha256.json'),continuationProof:path.resolve('logs/m5-5b-c3-convergence.json'),historicalBlockedFreezes:['logs/m5-5b-c0-blocked-freeze.json','logs/m5-5b-c2-blocked-freeze.json'],screenshots:[...proof.choice.screenshots.map(s=>s.file),dir+'/shots/m5-5b-always-allow.png',dir+'/shots/m5-5b-always-allow-narrow.png'],cleanup:{remainingOwned:0,listeners:0,workDirectories:0},concerns:proof.unresolved,protection:'Hash-addressed snapshot with before/after SHA checks; no read-only ACL'};
fs.writeFileSync('logs/m5-5b-freeze.json',JSON.stringify(freeze,null,2));fs.writeFileSync('logs/m5-5b-c3-report-preservation.json',JSON.stringify({prefix,reportBytes:fs.statSync(report).size,reportSha256:sha256(fs.readFileSync(report)),preserved:true},null,2));console.log(JSON.stringify({status:freeze.status,treeHash:hash,report,bytes:fs.statSync(report).size,prefixPreserved:true}));
