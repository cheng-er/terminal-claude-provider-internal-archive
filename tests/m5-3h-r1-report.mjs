import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {sha256} from './support/manifest.mjs';
const read=f=>JSON.parse(fs.readFileSync(path.join(mRoot,f),'utf8').replace(/^\uFEFF/,''));
const proof=read('logs/m5-3h-r1-final-convergence.json'),health=read('logs/m5-3h-r1-final-health.json'),code=read('logs/m5-3h-final-code-sha256.json');
assert(proof.passed);assert.equal(health.remainingOwnedCount,0);assert.equal(health.ownedListenerCount,0);assert.equal(health.remainingOwnedDirectories.length,0);
const loc=(file,needle)=>{const n=fs.readFileSync(path.join(mRoot,file),'utf8').split('\n').findIndex(s=>s.includes(needle))+1;assert(n>0,file+': '+needle);return file+':'+n;};
const rows=records=>records.map(r=>`| ${r.profile} | ${r.exit} | ${r.counts.tests}/${r.counts.pass}/${r.counts.fail}/${r.counts.skip} | ${r.cleanup} | [manifest](${path.relative(mRoot,r.manifest).replaceAll('\\','/')}) |`).join('\n');
const effects=proof.pairs.map(p=>{const count=c=>[c.write,c.Enter,c.kill,c.create].join('/');return `| ${p.profile} | ${count(p.oldRaw)} | ${count(p.newRaw)} | ${p.pass} | [证明](${path.relative(mRoot,p.evidence).replaceAll('\\','/')}) |`;}).join('\n');
const text=`

## 返工 1

状态：**DONE_WITH_CONCERNS**。产品修复、最终闸门和收敛证明完成；另登记既有 DOM 就绪夹具缺口，该文件按“已核对的测试不要动”保留。本节取代前文旧吸收语义、I2 未决结论、候选 hash 和持久字段清单。开工已实算 265 文件、\`c94d5996a3ed99181acf675fb9f878b9597b1dc71bfb75d07d0ca9cc2a02d0da\`，包含 N-4。未部署、未执行实际 vendor-sync、未访问记忆库、未派子任务。历史失败日志保留。

### 1. 吸收边界与失败结果

按 [裁定 2](M5-3h-裁定2.md)，撤销按操作标识关联和 awaitingPrompt 闸。Paseo 的 load 不提供加载原因或操作标识，messageId 在 load 之后才出现。等待 prompt 的探索候选 205b4045 破坏普通 refresh，r1-final-03 两份 UI 均为 109/99/10/0，cleanup=true，已废弃；见 [诊断](logs/m5-3h-r1-load-boundary-diagnosis.json)。最终方案保持 load/refresh 立即恢复，不按时间或后续普通消息推断身份。

owner 在 \`${loc('stage/terminal-chat/managed-owner.mjs','const spec=await buildLaunchSpec(')}\` 保存恢复启动票据。\`${loc('stage/terminal-chat/managed-owner.mjs','async absorbRecoveryRestart(')}\` 要求 starting、精确 agent/session/run/epoch/terminal、同 provider、恢复来源/UUID、实际 launch job 和参数一致、无已处理用户 turn。bridge 在恢复租约内重读 binding 并持久保存目标，见 \`${loc('stage/terminal-chat/managed-bridge.mjs','async requestResume(')}\`，marker 可跨 bridge 换代和 load/save 间隙。

吸收即清 marker、写 pending，**不提前转 running**；原有匹配登记确认 running 时才写 ready。失败、uncertain、退出、stop 时清 marker，并把 pending 标 failed。\`${loc('stage/terminal-chat/managed-bridge.mjs','restartReady(')}\`、\`${loc('stage/terminal-chat/bridge.mjs','managed.restartReady(')}\` 要求真实 running、请求匹配及新 run，或同 run 的精确 ready 回执；failed/uncertain 明确报错。\`${loc('stage/terminal-chat/managed-bridge.mjs','async finishPrompt(')}\` 在 prompt finally 清目标/回执，本地也清，避免 save 复活。下一次 start 不继承旧票据/回执。

\`${loc('stage/terminal-chat/managed-owner.mjs','scheduleStop(client,b,terminals,state,save,intent,file,deactivate=true)')}\` 仅在存在恢复票据或 pending 回执时先持久作废再执行 stop，普通 stop 保留即时发起时序。\`${loc('stage/terminal-chat/managed-owner.mjs','const invalid=b.state')}\` 的退出回执复核阻止 SDK 残留活终端误吞；实际 runtime program/argv 同样要与票据一致。

marker 的终点为 ready、failed、uncertain、退出、stop 或吸收。已就绪后的独立 restart 必须 stop/start。**接受的限制**：同一上层操作中，R2 若在 restart 到达前已就绪，仍会退出 R2 再启动 R3；这是协议没有操作标识的限制，已写入 MANAGED.md，产品不增加等待或延后 ready。

STALE-TERMINALS 刷新块与 47864cee 逐字相同；自然退出条件 kill 仍在 managed-owner.mjs:187。22 份 S1-T support 文件保持原 final-06 字节，known-restart 和已验收逐行核对规则未改，见 [源码复核](logs/m5-3h-r1-source-review.json)。

### 2. 断言核对与新增用例

restart 共 20 条，登记于 cases.json / coverage-map.json。逐项改动：

- 原第 0 条（原 tests/r3/m5-3h-restart.test.mjs:32）按 Opus 序列恢复至 ready、无普通消息、间隔后独立 restart。错误的 creates=1/stops=0 改为 2/1；lastRestartRequest 匹配断言保留。见 \`${loc('tests/r3/m5-3h-restart.test.mjs',"test('restored ready terminal later separate restart")}\`。
- 第 5 条在首次 starting 后固定屏障，严格要求吸收、只启动一次；第 7 条 bridge reload 和第 10 条第二归档周期用同样屏障，数量断言保留。第 11 条固定 ready 后才处理请求，按裁定 2 改为 creates=2/stops=1。第 12 条第二个 restart 仍必须新启动。
- 新第 13 条：未登记 starting 可先 pending，之后 failed/uncertain 必须 failed 回执、清 marker、restartReady 抛错。B3g 无吸收，按登记后普通 stop/start 的明确分支核对，覆盖图登记；候选必须满足严格失败结果断言。
- 新第 14～16 条：R2 已退出、普通 load 立即恢复且 ready 清 marker、启动失败后 finally/save 不复活目标。撤销探索方案的等待 prompt 期望。第 17～19 条：参数变化、错误 epoch/provider/UUID、已处理用户 turn 均不吸收。
- 原 reset UI 仅在测试侧加 SessionStart 前文件屏障：\`${loc('tests/r3/fake-claude.mjs','const startBarrier=')}\`、\`${loc('tests/r3/sol-reset-runtime.mjs','const barrier=')}\`。先观察精确 R2 的 pending，再释放并确认 running；依据裁定 2，产品无等待，原 UI 断言保留。

原查询失败会话隔离、真实活终端反例、普通恢复/restart、其余数量与状态断言保持，没有用放宽断言消除红灯。

### 3. I2 已解决：A 类夹具缺口

仅改 fake SDK：调用前记录 createAgentAttempt，agents.json rename 成功后才记录 createAgent 成功数；选择此方案是为了保留 coordinator 的真实 EPERM 重试并直接验证 key。见 \`${loc('tests/r3/regression/r3-coordinator.test.mjs',"async createAgent(a){call('createAgentAttempt'")}\`，诊断夹具同步。原 ===2 和 sleep(1100) 保留。\`${loc('tests/r3/regression/r3-coordinator.test.mjs',"test('I2 fake rename EPERM")}\` 注入首次 rename EPERM，要求 attempts=3、successes=2、实际 agents=2、前两次 idempotencyKey 相同。

覆盖图登记 [round-14](artifacts/runs/m5-3h-review-cand-i2/evidence/regression-logs/m5-3h-i2-round-14.json)。返工前的 M5-3h final-05 无原始 SDK 日志，**推断为同一机制**。proof.i2Resolution.status=resolved，不再未决。

### 4. 冻结、对照和闸门

最终 **265 文件**，treeHash **\`${proof.hash}\`**，完整清单 [final-code](logs/m5-3h-final-code-sha256.json)。相对 B3g 仅 ${code.differences.map(x=>'\`'+x.path+'\`').join('、')}；相对 N-4 起点是三个代码文件和 MANAGED.md，README 的 N-4 字节保持。testHash=\`${proof.testHash}\`，fixtureHash=\`${proof.fixtureHash}\`，最终 18 份统一。

入口：\`node m5/tests/m5-3h-gates.mjs <H> <全新label> full\`；本轮原始标签为 r1-final-06，复现须换新 label。完整 argv/cwd/退出码在各 log/manifest。[gate](logs/m5-3h-r1-final-gate.json)、[convergence](logs/m5-3h-r1-final-convergence.json) 均 **passed=true**。

最终集合为 r1-final-06 的 17 份通过 manifest，加同一 SUT/test/fixture hash 的一次完整新入口 UI 复跑。r1-final-06 新 UI 原始退出码 1、汇总 108/98/10/0、cleanup=true，场景未完成，不能作为通过证据：[原始红灯](artifacts/runs/m5-3h-r1-final-06-ui/manifest.json)。失败位于 m5-3f-scenarios：SDK timeline 已有 thinking、todo，而立即采到的 DOM 两者都没有；源文件第 44 行只等待后端，第 17 行 focusText 是一次性查找，并未等浏览器渲染。task-state 模块与 B3g 相同；两份 reset/RV 均已通过。只用全新隔离目录原样复跑一次完整 UI，不改产品、源码、等待或断言，结果 112/112、cleanup=true。该复跑是最终表的 UI 行；原始红灯仍纳入 proof.additionalEvidence 并逐文件核验 SHA256，未改写为通过。

此项定性为 **A 类 DOM 就绪夹具缺口**，证据及源文件 hash 见 [诊断](logs/m5-3h-r1-ui-dom-readiness.json)，coverage-map 已登记。定性已收敛，夹具缺少 DOM 等待的源代码按本轮边界保留；没有把此项当成产品修复，也不承诺该夹具今后不会再次抖动。

| profile | exit | tests/pass/fail/skip | cleanup | manifest |
|---|---:|---|---|---|
${rows(proof.gate.records)}

B3g 对照：独立 restart、已退出和失败结果反例绿；就绪前单次恢复吸收红，known-restart 红。旧候选 47864cee 的 Opus 独立 restart 探针红、最终候选绿。proof 逐条读 TAP，不把整个 profile 的红灯混称每条都红。

| B3g profile | exit | tests/pass/fail/skip | cleanup | manifest |
|---|---:|---|---|---|
${rows(proof.red.records)}

[操作边界](logs/m5-3h-r1-operation-boundary.json) 保存 intent 内容 hash 版本、activation/resume/restart ID、真实恢复租约 token、epoch/run 和 start/stop/input 来源栈。[真实 UI reset/RV](logs/m5-3h-r1-ui-reset-rv.json) 验证两份 UI：屏障先看到 starting/pending，再真实 ready；reset 目标仅 epoch 1、2，该操作内 R2 无 /exit；RV 各 12 项通过。未再扩大 RV 等待或放宽检查。

新旧计数一致；差异仅限原登记分支，未修改的 compare-effects 逐终端证明。原始计数不改写，具体如下：

| profile | 旧 write/Enter/kill/create | 新 write/Enter/kill/create | passed | 分支证明 |
|---|---|---|---|---|
${effects}

F13 保留 1000ms 门槛，无其他 suite 并发串行五次：${proof.performance.records.map(r=>r.timings[0].toFixed(4)+'ms').join('、')}，全部通过；记为“并发负载下偶发”，最终 B 串行。

探索轮 r1-final-01 保留 legacy-A 150ms 检查实际约 161.6ms 红灯、native 读取 coordinator.lock 空 JSON 的夹具就绪红灯，断言未改。205b4045 的 r1-final-03 被裁定淘汰。r1-final-04 的 legacy-A 另有测试 harness put() 的 Windows rename EPERM，完成两份 native 后在空闲端口和 cleanup=true 的边界结束，UI 仅开始复制尚未启动服务，已核验拥有权并清理。r1-final-05 两份 A 均在删除 agent 的 stop 即时发起断言失败：无条件 persist 等待改变了既有时序。最终改为仅 marker/pending 回执分支先持久作废，普通 stop 保持原时序；未改断言。B 完成清理后结束旧轮次，最终候选完整重跑，不混用旧产品/测试结果。所有中断均保存原记录，没有标通过；未结束非自有监听者。

### 5. 最终持久字段、部署、回退与风险

仅三个新增可选字段，v1 JSON，无迁移：

| 字段 | 写入、读取及终点 |
|---|---|
| managed.recoveryStart | owner.start 在最终 launch spec 后写入，absorbRecoveryRestart 读取身份/参数；ready、失败、不确定、退出、stop、吸收时清除 |
| managed.recoveryRestart | owner 吸收写 pending、登记写 ready、异常写 failed；ManagedBridge.restartReady 读取；prompt finally 清除，下次 start 不继承 |
| intent.restartTarget | requestResume 在恢复租约内按 binding 写入；owner 吸收门、readyManaged 读取；prompt finally 清除，open 不继承已完成请求 |

票据子字段：sourceRunId、agentId、acpSessionId、runId、epoch、provider、resumeSessionId、options、program、args、terminalId。回执子字段：requestId、runId、epoch、status、可选 error。目标子字段：agentId、acpSessionId、runId、epoch、terminalId、provider、resumeSourceRunId、resumeSessionId。已有匹配登记时在原 tick 确认 ready，不额外推迟；第 5 条新增严格断言证明这一点。

previousRunId、startActivation 无读取点，已删写入；旧 recoverySourceRunId、recoveryPromptRunId、awaitingPrompt、restartPromptId、restartFromRunId 停用，后续读写清理。历史 launch 保留。普通 owner.start 在 buildLaunchSpec 后生成新票据，并先清旧回执，此路径的 job 不带新票据/回执。其他启动路径原有 binding 展开可能把异常残留回执复制进历史 launch；按可选字段留证，不作为新 run 的吸收依据。

本轮未部署。§7 与 [部署说明](M5-4-部署说明.md) 统一：整包替换、**换 coordinator、刷新所有已有 managed bridge**，无配置/runtime/vendor 增量。旧 bridge 不提供精确目标、不能处理回执且可能残留 restartFromRunId，禁止混用。回退先暂停/排空、保存 code/state/launch/日志；确认无未消费 restart、starting/start-uncertain、stop/恢复中操作，recoveryStart 已结束、recoveryRestart 无 pending、restartTarget 所属 prompt 已结束；核查旧 restartFromRunId 来源和 preflight 的 close-timeout、takeover、pendingSessionStart、UUID、坏 JSON。先 dry-run 再审阅 apply，成套换代；不覆盖旧 state、不删 intent/填 ack 绕关。回退 B3g 重新暴露原缺陷。

部署文档位置：\`${loc('M5-4-部署说明.md','M5-3h 修改了')}\`、\`${loc('M5-4-部署说明.md','M5-3h 新增三个可选持久字段')}\`、\`${loc('M5-4-部署说明.md','禁止新旧 owner/bridge 混用')}\`。

已知风险：快速恢复先 ready 再收到 restart 时会多起 R3，这是裁定 2 接受的限制；混用版本有错误等待/多启动风险。既有 DOM 就绪夹具缺口仍保留，另有探索轮观察到的 Windows rename/锁发布和耗时抖动；未放宽断言，最终闸门的 18 份入口全部通过。仅 fake Claude，真实客户端联调由主会话另行安排；冻结为前后 hash 防护而非 ACL。收尾自有进程=0、6960/18460 自有监听=0、自有临时目录=0，见 [health](logs/m5-3h-r1-final-health.json)。
`;
const report=path.join(mRoot,'M5-3h-实施报告.md');let original=fs.readFileSync(report,'utf8');assert(!original.includes('## 返工 1'));
const start=original.indexOf('## 7. 相对 B3g'),next=original.indexOf('\n## ',start+1);assert(start>=0);const end=next<0?original.length:next;let section=original.slice(start,end);
section=section.replace(/相对 B3g 改动：[^\n]+/,'相对 B3g 改动：bridge.mjs、managed-bridge.mjs、managed-owner.mjs、MANAGED.md、README.md。README 保留起点 N-4 字节；MANAGED 在 N-4 上补充裁定 2 的状态边界及快速就绪限制。vendor 未变，无用户级配置或 runtime 增量。最终 hash 见末尾返工 1。');
section=section.replace(/新增可选持久字段：managed 的 previousRunId[^\n]+/,'新增可选持久字段最终为 managed.recoveryStart、managed.recoveryRestart、intent.restartTarget，读取点和终点见返工 1。previousRunId、startActivation 及旧关联字段停止写入。普通 owner.start 先清旧票据/回执，在 buildLaunchSpec 后生成新票据；其他路径原有 binding 展开可能留历史可选字段。禁止版本混用，旧 bridge 可能残留 restartFromRunId 且无法处理新回执。');
section=section.replace('也需要 refresh 已有 managed agent 的 bridge','也需要 refresh 所有已有 managed agent 的 bridge');
section=section.replace(/回退前先暂停\/排空并留存当前 code\/state\/launch\/日志[^\n]+/,'回退前先暂停/排空并留存当前 code/state/launch/日志，运行当前 rollback-preflight；检查 close-timeout、未完成 takeover、pendingSessionStart、UUID 投影及坏 JSON。确认无未消费 restart、starting/start-uncertain、stop/恢复中的操作；recoveryStart 已结束、recoveryRestart 无 pending、restartTarget 所属 prompt 已结束，核查旧 restartFromRunId 来源。先 downgrade dry-run 再审阅 apply，成套换 coordinator 并刷新所有已有 managed bridge，复核字节/日志。不可删 intent、填 ack 或用旧 state 覆盖新副作用。回退 B3g 重新暴露原缺陷。快速恢复先 ready 后收到 restart 会正常退出 R2 再起 R3，此限制按裁定 2 接受。');
original=original.slice(0,start)+section+original.slice(end);
fs.writeFileSync(report,original+text);fs.copyFileSync(path.join(mRoot,'logs/m5-3h-r1-final-convergence.json'),path.join(mRoot,'logs/m5-3h-final-convergence.json'));
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-r1-report-receipt.json'),JSON.stringify({at:new Date().toISOString(),report,sha256:sha256(fs.readFileSync(report)),priorReport:sha256(fs.readFileSync(path.join(mRoot,'logs/m5-3h-r1-report-before.md'))),finalHash:proof.hash,passed:true},null,2));console.log(report);
