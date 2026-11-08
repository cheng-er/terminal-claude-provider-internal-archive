import fs from 'node:fs';import path from 'node:path';import {mRoot} from './support/snapshot.mjs';
const read=n=>JSON.parse(fs.readFileSync(path.join(mRoot,'logs',n),'utf8').replace(new RegExp('^'+String.fromCharCode(0xFEFF)),''));
const proof=read('m5-3h-final-convergence.json'),code=read('m5-3h-final-code-sha256.json'),health=read('m5-3h-final-health.json');
if(!proof.gate.complete||health.remainingOwnedCount||health.ownedListenerCount)throw Error('Report requires complete gate and final health');
const i2=fs.existsSync(path.join(mRoot,'logs/m5-3h-i2-diagnosis.json'))?read('m5-3h-i2-diagnosis.json'):null;
if(!proof.passed&&i2?.classification!=='C-suspected')throw Error('Failed gate needs an explicit adjudicated unresolved finding');
const rel=p=>path.relative(mRoot,p).replaceAll('\\','/'),counts=c=>[c.tests,c.pass,c.fail,c.skip].join('/');
const line=(file,text)=>{const i=fs.readFileSync(path.join(mRoot,file),'utf8').split('\n').findIndex(l=>l.includes(text));if(i<0)throw Error('line not found '+text);return file+':'+(i+1);};
const refs={legacySelection:line('tests/support/run.mjs',"selected.some(c=>c.file==='m5-3f-r4-upgrade.test.mjs')"),fixtureRules:line('tests/r3/m5-3-rules.test.mjs',"terminals:order.includes('exit')"),fixtureOwner:line('tests/r3/rework-owner.test.mjs',"let creates=0,live=["),fixtureResume:line('tests/r3/sol-rework.test.mjs','listTerminals:async()=>({terminals:[]})'),refresh:line('stage/terminal-chat/managed-owner.mjs',"if(b.state!=='new'"),reread:line('stage/terminal-chat/managed-owner.mjs','    intent=await readJson(path.join(dir,name))'),absorb:line('stage/terminal-chat/managed-owner.mjs','intent.restartFromRunId&&'),origin:line('stage/terminal-chat/managed-owner.mjs','b.recoverySourceRunId=b.state'),prepare:line('stage/terminal-chat/managed-bridge.mjs','async preparePrompt'),request:line('stage/terminal-chat/managed-bridge.mjs','async requestResume'),ready:line('stage/terminal-chat/bridge.mjs','const restartFromRunId='),prompt:line('stage/terminal-chat/bridge.mjs','await managed?.preparePrompt'),cases:line('tests/r3/m5-3h-restart.test.mjs',"test('restart archived"),known:line('tests/support/known-restart.test.mjs',"test('B3G-RESTART"),perf:line('tests/r3/regression/r1-hook.test.mjs',"test('F13 hook outside"),runner:line('tests/support/run.mjs','--test-concurrency='),effects:line('tests/support/compare-effects.mjs','173|187')};
const table=proof.gate.records.map(r=>`| ${r.suite}/${r.profile} | ${r.exit} | ${counts(r.counts)} | ${r.cleanup} | [manifest](${rel(r.manifest)}) |`).join('\n');
const redTable=proof.red.records.map(r=>`| ${r.profile} | ${r.exit} | ${counts(r.counts)} | ${r.cleanup} | [manifest](${rel(r.manifest)}) |`).join('\n');
const perfTable=proof.performance.records.map((r,i)=>`| ${i+1} | ${r.timings[0].toFixed(3)} | ${counts(r.counts)} | ${r.exit} / ${r.cleanup} | [manifest](${rel(r.manifest)}) |`).join('\n');
const effects=proof.pairs.map(p=>`| ${p.profile} | ${Object.values(p.oldRaw).join('/')} | ${Object.values(p.newRaw).join('/')} | ${p.pass} | [逐差异证明](${rel(p.evidence)}) |`).join('\n');
const effectSummary=proof.pairs.map(p=>{const e=JSON.parse(fs.readFileSync(p.evidence));return `${p.profile}：逐终端 kill 差异 ${e.killDifferences.length}、输入差异 ${e.writeDifferences.length}`;}).join('；');
const priorI2Table=i2?['legacy-B','B'].map(profile=>{const file=path.join(mRoot,'artifacts/runs/m5-3h-final-05-'+profile+'/manifest.json'),m=JSON.parse(fs.readFileSync(file));return `| final-05/${profile} | ${m.exitCode} | ${counts(m.counts)} | ${m.cleanup.ok} | [原始 manifest](${rel(file)}) |`;}).join('\n'):'';
const text=`# M5-3h 实施报告

状态：${proof.passed?'DONE':'NEEDS_CONTEXT'}。两项 restart 产品缺陷已修复；最终 ${proof.gate.records.length} 份旧/新入口矩阵已跑完（本轮原始 matrix.passed=${proof.gate.passed}），汇总放行 proof.passed=${proof.passed}；未部署。${proof.passed?'':"此前完整 B 的 I2 出现 3 !== 2，按《裁定1》C 疑似保留真实红灯，交主会话决定另开一轮或接受。没有改绿或标为 known-fail。"}

## 1. 起点、边界与最终候选

起点实算 265 文件、treeHash \`9ca72e2007337736aeeee37dfe7099cdb109657da7b36935f1ff1cd699eb041a\`，与任务一致，见 [起点清单](logs/m5-3h-start-code-sha256.json)。最终仍为 ${code.files} 文件，treeHash **\`${code.treeHash}\`**；完整 SHA 清单及相对 B3g 差异见 [final-code-sha256](logs/m5-3h-final-code-sha256.json)。冻结副本为 \`artifacts/snapshots/${code.treeHash}/terminal-chat/\`，执行前后 hash 一致。

只改 stage、测试和本单证据/报告；未读写 Obsidian、线上安装/registry、用户配置，未连接 16868。只使用 fake Claude、6960/18460；每次启动前等端口空闲，没有复用或结束他人的监听者。没有运行实际 vendor-sync，仅保留 A 的不存在源目录拒绝回归。

## 2. B3G-RESTART-STALE-TERMINALS

根因是 owner tick 使用开始时的 terminals，在异步 fetch/stop/kill 后仍据旧列表拒绝启动。选择在归档恢复或新 resume 请求的终端判断前重新 listTerminals（\`${refs.refresh}\`）：它能同时覆盖自然退出、kill，以及活终端仍在的反例，比额外轮询 kill 回执更直接。

查询抛错、response.error 或 terminals 非数组时，记录 managed-terminal-refresh-skipped 并返回当前 binding；不消费请求、不写 start-failed，也不抛给 coordinator。下一会话仍能启动，下一 tick 可重试。活终端仍按原身份/workspace 检查阻止重复启动。

原 known-restart 的两条断言未删、未反转；只补齐可实际进入 start 的假 create/rename 和 runtime.claudePath，并加强 starting/一次 create 断言（\`${refs.known}\`）。否则产品修复后，会被 fixture 缺少启动配置挡住，不能验证产品。catalog 标签已改为普通 regression；known-fail/legacy-known-fail 仅保留历史 CLI 名，不再登记为开放 known-fail。

## 3. B3G-RESET-EXTRA-LAUNCH-SUSPECTED 的定性与修复

独立 registry 的真实冻结 ManagedBridge + ManagedOwner、纯假 SDK 用屏障证明：一次归档恢复加首次显式 restart，在 B3g 会 create epoch 2 → 生命周期 /exit + Enter → create epoch 3。共享 m5-agent.json 不是该问题成立的必要条件，因此定性为产品缺陷，不按 fixture 干扰放行。

选择“显式 restart 被恢复启动吸收”。owner 记录恢复来源；bridge 将首次 restart 的源 run 与请求一次保存，owner 在 recovery lease 内重读 intent（\`${refs.reread}\`），核对终端身份、恢复来源、首次操作 claim 和启动参数后消费请求，随即清掉恢复标记（\`${refs.absorb}\`）。普通第一次消息会持久登记 claim；之后单独的 restart、连续第二次 restart 都走原 stop/start。

完整 UI 另外揭示连续 session/load 和“准备完成、请求尚未保存”的间隙，故关联按恢复 run 持久保存，允许 bridge 换代；没有靠 activation UUID 或等待时间猜同一操作。\`${refs.prepare}\` / \`${refs.request}\` 负责原子发布；\`${refs.ready}\` / \`${refs.prompt}\` 让 ready 等待已消费的请求及源 run 之后的 running，而不是误等另一代启动。已有归档恢复和普通 restart 的启动参数/UUID 断言保留。

新增 13 项回归位于 \`${refs.cases}\`，登记在 cases.json / coverage-map.json：恢复前/starting/恢复后、跨 provider reload、正常消息后重载、取锁前旧 intent、准备与发布跨恢复、重复归档周期、连续第二次 restart、真实活终端，以及三类查询故障和会话隔离。各轮 \`m5-3h-*-sequence.json\` 保存完整 intent 版本、真实 recovery lease token、epoch、start/stop/输入/kill 来源栈；不是实际 daemon coordinator 锁的伪造替代。

### 修复前红、修复后绿

以下 B3g 仍是真失败（skip=0），快照没有修改。最终候选的对应旧/新回归均通过，见第 6 节。

| B3g profile | exit | tests/pass/fail/skip | cleanup | 证据 |
|---|---:|---|---|---|
${redTable}

新旧侧均为同一 testHash \`${proof.testHash}\`、fixtureHash \`${proof.fixtureHash}\`。原 S1-T 历史失败 proof 保持原样。

[屏障时序与最终 UI 专项证明](logs/m5-3h-restart-adjudication.json) 同时核对了最小复现的 2 次/1 次启动、kill 后刷新顺序，以及旧/新 UI 仅 epoch 1→2、同次操作没有 /exit。

## 4. RV 与 F13

修复期间候选曾重现 RV 在新 run 日志创建前同步 readFile 的 ENOENT；随后同 run 的 ready、RV hello one submit/receipt 均出现，证据保存在被替代候选的归档目录。最终候选两条完整 UI 入口均保留 RV 的 12 项原断言并通过，未再出现 ENOENT，未加 catch、等待或放宽断言。没有把新的/疑似产品失败当作 fixture 就绪问题隐藏。

F13 仅在测试侧打印 hook 精确 elapsed，原 1000ms 门槛不变（\`${refs.perf}\`）。最终候选 B profile 串行运行 5 次，发起前检查没有其他 node --test suite；五次精确耗时及 B 的真实计数见下表。${proof.performance.records.every(r=>r.exit===0)?'五次 B 均 77/77、cleanup=true，F13 按任务口径记为“并发负载下偶发”。':'F13 与 I2 分别报告，不将 I2 失败冒充性能失败，也不将 F13 通过冒充整份 B 通过。'}最终闸门的旧/新 B 也串行。

| 次数 | hook ms | tests/pass/fail/skip | exit / cleanup | 证据 |
|---|---:|---|---|---|
${perfTable}

此前探索性五次也通过，但使用过不同阶段的候选/测试 hash，未拿来代替上述最终同快照五次证据。

## 5. 测试适配与 S1-T support 核对

support 目录结构和 adapter 未改。仅三处既有 support 文件变化：

1. \`${refs.runner}\`：旧/新 B 的 test-concurrency=1，其他 profile 保留 4；用于 F13 的受控串行测量。run.mjs 另将历史 r5 测试体替换限定到实际选中 m5-3f-r4-upgrade.test.mjs 的旧 profile，避免误影响 runner 自检。
2. known-restart：补齐启动 fixture，原失败断言保持；原因见第 2 节。
3. \`${refs.effects}\`：条件自然退出清理的严格行号集合由 B3g :173 增加最终 owner :187；仍核对双方 code=0 退出回执、kill 在退出之后、成功 create 所有权和无重复 kill，允许分支集合未扩大。

三处旧 unit 假 client（m5-3-rules、rework-owner、sol-rework）补 listTerminals，使其反映原 fake stop 和显式活终端变化。首次 A 的 504/507 红灯均为缺此新查询边界；原断言未改。F13 只加计时输出；新增 legacy-self 仅用于同快照旧入口对照，新增 restart-ui 仅聚焦原五个 UI 职责。

上述 fixture 位置：${refs.fixtureRules}、${refs.fixtureOwner}、${refs.fixtureResume}；r5 选择位置：${refs.legacySelection}。

旧 self 首轮为 25/27：两个 r5 故障注入子进程返回 0，真实红灯保留。根因是任何 legacy profile 都会换成缺少新故障注入的历史 r5 测试体。修复只限制替换范围，自检仍经保留的旧命令包装执行当前故障测试，原“注入必须非零”和清理断言未改。修正后重新冻结并重跑完整矩阵、五轮 B 及基线红灯，不混用旧 runner 版本的通过证明。

final-05 的 legacy-ui 另在 m5-3f-r2-unknown.mjs:23 等 coordinator 换代时遇到 Unexpected end of JSON input。该表达式只读 coordinator.lock；产品 coordinator.mjs:23 先 open(wx)，:32 才 writeFile，新锁在此窗口可以是零字节。原失败没有记录该次 read 的长度，不能声称直接采到零字节；源码确定存在发布窗口。仅把这个 fixture 等待中的零字节视为“尚未发布”；ENOENT 仍按原行为表示旧锁已消失，非空坏 JSON 继续抛错，30000ms 超时与全部场景检查保持。见 [夹具定性与精确改动](logs/m5-3h-lock-publication-fixture.json)。原 [05 失败 manifest](artifacts/runs/m5-3h-final-05-legacy-ui/manifest.json) 的 107/107/1/0 为原始无效计数（场景未完成），不据此宣称通过。修正后在 final-06 的新封存语料重跑所有 profile、B3g 红灯和五次 B。

任务专用调度、证明、恢复、报告脚本放在 tests/m5-3h-*.mjs，未重构通用 runner。被替代的 UI 候选没有冒充完成：两次中断均保存诊断，按 PID/CreationDate/命令行核对只结束自有进程；现有清理脚本曾遇进程自然消失的 Stop-Process 竞态，原错误保留，随后独立 health 及 owned recovery 证明为零再删除本轮工作区。

## 6. 最终闸门

统一命令为 \`node tests/support/run.mjs --sut <冻结副本> --expected-tree-hash ${code.treeHash} --suite <suite> --profile <profile> --run-root <全新绝对目录>\`。具体完整 argv/cwd/版本、退出码、必选模块观察、原始 SDK/PTY、前后 hash、cleanup 均在 manifest；不能把原始调用次数当成 CLI 执行 ACK。

| suite/profile | exit | tests/pass/fail/skip | cleanup | manifest |
|---|---:|---|---|---|
${table}

| 汇总/专项命令 | exit | 含义 |
|---|---:|---|
| node tests/m5-3h-final-six.mjs | 0 | 调度完整结束；内部各阶段退出码逐项记录，不表示放行 |
| node tests/m5-3h-proof.mjs m5-3h-final-gate.json m5-3h-before-06.json m5-3h-performance-06.json | ${proof.passed?0:1} | 放行汇总；未决 I2 继续阻断 |
| node tests/m5-3h-adjudication.mjs | 0 | 两项 restart 与 RV 专项证据核对 |
| powershell -NoProfile -File tests/m5-3h-health.ps1 | 0 | 自有进程/监听/临时目录为零 |
| node tests/m5-3h-audit.mjs | 0 | 证据完整性与执行边界核对，不改写放行状态 |

原始 SDK 副作用按 write/Enter/kill/create 列示；每一处差异有脚本证明，集合外会令 proof 失败。

| profile | 旧入口 | 新入口 | 比较通过 | 证据 |
|---|---|---|---|---|
${effects}

${effectSummary}。总数相同也继续逐终端比较；每个条件 kill 差异都保存两边退出回执、原始调用时间/栈、成功 create 所有权与无重复 kill 证明。允许分支没有因本轮差异扩大。

[最终收敛证明](logs/m5-3h-final-convergence.json) 为 **passed=${proof.passed}**。全部 skip=0；manifest 的 processCheck 和 cleanup 全部通过。${proof.gate.passed?'final-06 当前矩阵新旧计数一致。': '当前矩阵存在红灯，计数及失败原因按上表原样保留。'}${proof.passed?'':'此前 final-05 的 B 旧入口 77/77、新入口 76/77（I2 为 3 !== 2）的真实红灯继续阻断放行；后续相同断言通过不能证明这次未修复的偶发问题消失。proof.gate.priorUnresolvedEvidence 保留原 manifest，proof.failures 明确列出未决项，未添加允许分支绕过。'}

${i2?`### I2 的限额定位（裁定1）

分类：**${i2.id} / C 疑似**。原始完整 B 的第 4 条 I2 断言为 3 !== 2；其 fixture 已由 runner 正常清理，原轮没有保存 calls.ndjson，不能倒推多出的那次属于 one 还是 two，也不能用后续全绿重试抹掉原失败。

未决原始闸门（语料 33c0092c…，保留红灯，不充作 final-06 的绿色 profile）：

| 原始入口 | exit | tests/pass/fail/skip | cleanup | 证据 |
|---|---:|---|---|---|
${priorI2Table}

已按 [裁定1](M5-3h-裁定1.md) 的 40 次上限，在 B3g 和本候选各单跑原顺序 I2 20 次；原断言 === 2、sleep 1100、首 agent 就绪条件均保留。新增 i2-diagnostic profile 只用于诊断，已登记 cases.json / coverage-map.json。诊断后因为 unknown 场景的锁发布夹具修正，重新冻结 final-06 语料；最终 18 profile、B3g 红灯和 F13 五轮统一使用 ${proof.testHash}，未混用 05 的通过证明。

${i2.summaries.map(s=>`- ${s.side}：${s.counts.tests} 次，红灯 ${s.counts.fail}，exit=${s.exit}，cleanup=${s.cleanup}；[manifest](${rel(s.manifest)})。`).join('\n')}

每轮保存 fake SDK 每次 createAgent 的 at、参数/idempotencyKey、registration/session、bindings、agents 和调用栈，以及归档读/发布前后快照；见 [I2 原始证据索引](logs/m5-3h-i2-diagnosis.json)。80 次创建均为 one 后 two，调用栈均指向 coordinator.mjs:133 的传统创建分支。coordinator.mjs:64-66 的 runtime 默认 {}，本夹具不写 runtime，runner 清除了继承的 TERMINAL_CHAT_ 环境变量；managedEnabled 为假，因此没有构造/调用 ManagedOwner，也没有启动 bridge。静态 import 会求值 managed-owner 模块声明，但本轮 owner 修改都在未调用的方法体内；这与只检查 coordinator 字节相同不同。coordinator、hook/register、registration、registry 等实际路径源码与 B3g 逐文件相等。

原拟使用 NODE_V8_COVERAGE 加强动态证明，但 40 份收据都没有覆盖文件；Windows 子进程终止没有得到覆盖落盘，**没有把缺文件写成零调用**。调用链结论依赖实际 create 栈、执行环境与明确分支，不声称测得方法覆盖次数。没有为补 V8 证据超过 40 次上限。

归档用的是原子替换，但不是合并更新；这与 S1-T 先前“半 JSON 发布”裁定不同。40 轮的 archive-read→archive-published 区间均没有新的 SDK 调用；B3g 有 1 轮首 agent 可见时 bindings 尚未提交，但该轮也只有 2 次创建并通过。当前候选没有出现这类未提交采样。这些结果没有证明原失败是丢失更新或就绪问题，因此没有给 I2 补等待或修改共享 fixture，也没有改产品。最小复现思路是继续在首 create 发布/首 bindings 提交/第二 SessionStart/归档 fork 的边界加受控屏障，保留注册锁与每次 create 的 runId，定位多出的代次；本轮已到 40 次单跑上限，不继续抽样。

需要主会话：决定另开一轮定位/修复，或明确接受此候选带该红灯；本报告不替主会话放行。
`:''}

## 7. 相对 B3g 的差异、部署和回退

相对 B3g 改动：${code.differences.map(r=>'\`'+r.path+'\`').join('、')}。其中 README/MANAGED 是起点已包含的 S1-T 两份文档；本单产品代码只改 bridge.mjs、managed-bridge.mjs、managed-owner.mjs。vendor 字节未变，没有用户级配置或 runtime 增量。

本单未部署。按 [M5-4 部署说明](M5-4-部署说明.md) 第 3～5 节整包部署：暂停新管理操作并排空 writer，核对锁 token、PID、CreationDate、命令行，停止旧 coordinator；先 upgrade --apply 创建全新 backup，再备份 state，核对完整代码清单。**需要换 coordinator，也需要 refresh 已有 managed agent 的 bridge**；只替换磁盘代码不能让内存里的 owner/bridge 生效。没有 provider 配置变更，无需为此 reload daemon config；bridge 刷新按说明使用已授权的 refreshAgent/reload 流程。

新增可选持久字段：managed 的 previousRunId、startActivation、recoverySourceRunId，以及 intent 的 restartFromRunId、recoveryPromptRunId（\`${refs.origin}\` 和 managed-bridge）。launch-spec.mjs:11 展开 binding，因此这些 managed 字段也会随当时的 launch/<run>.json 历史记录保存。仍为 v1 的附加字段，无数据库迁移；旧字段缺失按原行为处理，旧代码会忽略这些附加字段。恢复 marker 在当前 binding 消费后删除，历史 launch spec 保留当时的来源记录；普通 restart 不会持续被吸收。进程换代必须成套完成，避免旧 bridge 与新 owner 混用。

回退前先暂停/排空并留存当前 code/state/launch/日志，使用当前代码的 rollback-preflight；核查 close-timeout、未完成 takeover、pendingSessionStart、UUID 投影一致及坏 JSON。另确认本轮 restartRequest 已被 lastRestartRequest 消费、没有 starting/start-uncertain 或正在 stop/恢复的请求；不能删 intent 或填 ack 绕过。先 downgrade dry-run 再按审阅结果 apply，换代 coordinator 并刷新 bridge，复核目标字节/版本及运行日志。不要用旧 state 直接覆盖已经发生新副作用的状态。回退 B3g 会重新暴露这两项缺陷。

## 8. 收尾与已知风险

最终自有进程 ${health.remainingOwnedCount}，6960/18460 自有监听 ${health.ownedListenerCount}；完整只读核对见 [final-health](logs/m5-3h-final-health.json)。每个最终 run 的工作目录和本单中断轮 owned 目录均清理，旧 fixture、历史 proof 和真实 preview/reviewHash/diff/previous-vendor 未清理。

产品最终差异的人工复查见 [source-review](logs/m5-3h-source-review.json)：核对会话隔离、活终端反例、身份/来源/参数保护、原子发布、连续第二次 restart 和持久字段兼容。按任务边界没有再派子智能体，不将此记录称为独立验收。

[最终证据审计](logs/m5-3h-final-audit.json) 的 passed 仅指证据、来源、语法和边界核对；其 gatePassed=${proof.passed}，没有将未决红灯改绿。

${proof.passed?'未发现未解决的本单产品/fixture 红灯。':'未解决项为 I2 EXTRA-CREATE 疑似基线缺口，整体闸门为红，未达到部署放行条件。'}验证仅用 fake Claude；不代替主会话另行授权的真实 Claude 客户端/Hook 实测。冻结副本仍只有前后 hash 防护，没有强制只读 ACL。F13 的结论限于本机受控串行运行；并发性能门槛没有被放宽。S4b 并发 cleanup、S1-L/S1-O 增量仍不属于本单。
`;
fs.writeFileSync(path.join(mRoot,'M5-3h-实施报告.md'),text);console.log(JSON.stringify({report:path.join(mRoot,'M5-3h-实施报告.md'),lines:text.split('\n').length,refs}));
