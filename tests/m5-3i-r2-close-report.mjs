import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {manifest,sha256} from './support/manifest.mjs';
const read=f=>JSON.parse(fs.readFileSync(path.join(mRoot,f),'utf8').replace(/^\uFEFF/,''));
const draft=process.argv.includes('--draft'),start=read('logs/m5-3i-r2-start.json'),freeze=read('logs/s1t-test-freeze-m5-3i-r2-final2.json'),code=manifest(path.join(mRoot,'stage/terminal-chat'));
let proof,health,records=[],totals={tests:0,pass:0,fail:0,skip:0};
if(!draft){proof=read('logs/m5-3i-final-convergence.json');health=read('logs/m5-3i-final-health.json');assert(proof.passed);assert.equal(proof.hash,code.treeHash);assert.equal(proof.testHash,freeze.testHash);assert.equal(health.remainingOwnedCount,0);assert.equal(health.ownedListenerCount,0);assert.equal(health.remainingOwnedDirectories.length,0);records=[...proof.gate.records,...proof.repeat.records];for(const r of records)for(const k of Object.keys(totals))totals[k]+=r.counts[k];}
for(const f of start.protectedFiles)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.file))),f.sha256,f.file);
for(const f of freeze.files)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.source),'utf8')),f.before,f.source);
for(const f of freeze.core)assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/support',f.file))),f.sha256,f.file);
assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),freeze.catalog);assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs'))),freeze.legacy);
const loc=(file,needle)=>{const n=fs.readFileSync(path.join(mRoot,file),'utf8').split(/\r?\n/).findIndex(s=>s.includes(needle))+1;assert(n>0,needle);return '`'+file+':'+n+'`';};
const owner='stage/terminal-chat/managed-owner.mjs',bridge='stage/terminal-chat/managed-bridge.mjs',lease='stage/terminal-chat/terminal-lease.mjs',failure='tests/r3/m5-3i-stop-failure.test.mjs',receipt='tests/r3/m5-3i-stop-receipt.test.mjs';
const rel=p=>path.relative(mRoot,p).replaceAll('\\','/'),counts=r=>['tests','pass','fail','skip'].map(k=>r.counts[k]).join('/');
const table=rows=>['| profile / 对照 | exit | tests/pass/fail/skip | cleanup | manifest |','|---|---:|---|---|---|',...rows.map(r=>`| ${r.profile}${r.manifest.includes('ui-repeat')?'（完整 UI 再跑一次）':''} | ${r.exit} | ${counts(r)} | ${r.cleanup} | [manifest](${rel(r.manifest)}) |`)].join('\n');
const controls=!draft?[...Object.values(proof.r2Controls).flatMap(g=>g.records),...proof.baseLease.records,...proof.n1Red.flatMap(g=>g.records),...proof.red.records,...proof.b3g.records]:[];
const measured=draft?'':proof.r2Evidence.map(e=>{const t=e.traces;return `${e.profile}：持续 stop 异常 ${t['persistent-stop'].calls} 次调用、notice、drain=${t['persistent-stop'].drainMs}ms；关闭 client ${t['closed-client'].calls} 次调用；当前 client 轨迹 ${t['current-client'].used.join(' -> ')}；永久写失败 ${t['retry-limit'].writes} 次写/${t['retry-limit'].events.filter(x=>x.name==='managed-stop-retry').length} 次重试；占用 lease 的 drain=${t.drain.drainMs}ms，下一代 archived、交接删除=${t.drain.replay.journalRemoved}，全部 unhandled=[]。`;}).join('\n\n');
const section=`## 10. 返工 2：区分 stop 异常、限定重试与有界 drain

### 10.1 起点、失败证据及保护范围

开工逐文件计算得到 ${start.code.files} 文件、treeHash \`${start.code.treeHash}\`，与指定 dcc5b46d 一致，记录 \`logs/m5-3i-r2-start.json\`。本轮保留前两轮记录；第 9 节的永久重试风险及“没有新增文件格式”结论由本节替代。原 lease 测试、严格第 13 条、三处夹具整改共 ${start.protectedFiles.length} 份文件字节受保护，restartReady 完整函数与 dcc 原样匹配；原行尾保留。

先增加持续 stop 抛错、已关闭 client、当前 client、持久化永久故障上限、drain/下一代交接 5 条失败测试，再改产品；初次 dcc 证据 \`artifacts/runs/m5-3i-r2-first-red-stop-failure/manifest.json\` 为 exit=1、5/0/5/0、cleanup=true。改正后的回执组初次 dcc 为 4/3/1/0，见 \`m5-3i-r2-first-receipt-stop-receipt\`。最终同语料红灯见下表，不能把预期红计作产品通过。

### 10.2 改动与取舍

- ${loc(owner,'STOP_RETRY_LIMIT=')}：初次尝试后最多重试 3 次，间隔 1000ms。只重试 lease busy，或终端已成功停止之后的持久化/收尾错误。每次安排和执行分别记录 \`managed-stop-retry\`、\`managed-stop-retry-attempt\`。停止阶段的非租约异常写 close-timeout、error 和用户 notice，记录 \`managed-stop-error\`，不再重试整个 stop；身份不符直接返回 close-timeout 的路径也补 notice。
- ${loc(owner,'retryStops(client,terminals)')}：tick 提供当前 client/terminals，实际尝试时读取当前上下文，不再捕获调度时 client。drain 不再重新发起尚未成功的 stop。正在执行的初次 stop 可以正常收尾，保留先持久作废再 stop 的正常顺序。
- ${loc(owner,'async drain()')}：drain 截止 15000ms，期限到后取消 lease 等待并最多再等待交接 1000ms。${loc(lease,'signal}={}') } 为原 lease 增加可选取消信号；未传信号的调用仍是原 12 秒语义。${loc(owner,'async stop(client')} 将信号传入 stop 自有 lease 和循环。coordinator 原 \`finally -> managed.drain() -> client.close()\` 顺序未改；探针在 drain 返回后自然退出，断言剩余任务 0。不会以强制退出伪装候选成功。
- ${loc(owner,'handoff:reason=>')}：达到重试上限或 drain 截止时，明确结束该任务，写独立持久交接 \`terminal-writes/stop-<sid>.json\`。已确认停掉的终端写 archived 加 \`stop-persist-failed\` notice；未确认停止写 close-timeout 加 notice，不冒称已停。事件为 \`managed-stop-handoff\`；交接写入失败明确记录 \`managed-stop-handoff-error\`。普通 managed 记录在 lease 仍被占时可能保持旧值，交接是该窗口的权威终态。
- ${loc(owner,'async recoverStops(')}：下一代 owner 在第一轮 tick 扫描交接，使用同一 recovery lease 非阻塞接手，校验 agentId/runId/epoch，落回 managed/intent 后删交接。未确认停止时用新采样的终端列表复核；仍存在的终端保留 close-timeout，已不存在才归档。每个 owner 每份交接最多接手一次，失败保留文件并记 \`managed-stop-handoff-pending\`，成功记 \`managed-stop-handoff-applied\`。因此不在新一代恢复无上限 stop 重试；显式新操作仍可由用户发起。
- ${loc(owner,'readStopHandoff(')}、${loc(bridge,'const handoff=')}：bridge 和 owner 使用匹配本 run 的交接结果，bridge 在交接窗口跳过需 recovery lease 的心跳/自动 save，避免旧 running 或 ready 遮盖明确失败。旧 run 交接不影响新 run。接受的 ${loc(bridge,'restartReady(b,')} 栅栏函数未变。失败回执 merge 规则仍保留 owner 写入的 failed，marker 不复活。

中间候选 bc8 的回执屏障测试暴露 drain 过早拦截已开始的 stop，修正后定向 4/4；审查时发现并修正旧 run 交接误判。391ce065 的早期矩阵因此中止，不计入最终结果。被测 runner 已正常清理；只结束记录 PID/CreationDate 对应的自有驱动，见 \`logs/m5-3i-r2-interrupted-matrix-owner.json\`。最终只用下面同一个候选快照。

### 10.3 R1-2 用例语义与三版本预期

${loc(receipt,'real stop errors')} 将原“stop 抛错仍会重试”改成持续故障、单次 stop、close-timeout、可见 notice、drain 返回及无未处理 reject。前三条已通过的回执语义不变。持续故障注入不在第二次自行恢复；另有永久 managed 写失败（4 次尝试）和持续 lease 占用的注入。新增断言登记 ${loc('tests/cases.json','"id": "m5-3i-r2-stop-failure"')} 与 ${loc('tests/coverage-map.json','"m5_3i_rework2"')}。

| stop-receipt 条目 | 18816c7a | dcc5b46d | 新候选 | 原因 |
|---|---|---|---|---|
| finishPrompt 合并保留 interrupted-by-stop | 绿 | 绿 | 绿 | owner 的 failed 回执优先保留 |
| archive 栅栏拒绝陈旧 ready | 红 | 绿 | 绿 | 188 缺该异常窗口栅栏 |
| stop 成功后持久化间隔重试、不重复 stop | 红 | 绿 | 绿 | 188 未捕获写入 reject |
| stop 持续异常 -> close-timeout + notice + drain | 绿 | 红 | 绿 | 恢复 188 异常语义 |

| stop-failure 条目 | 18816c7a | dcc5b46d | 新候选 |
|---|---|---|---|
| 持续 stop 异常有界、notice、drain | 绿 | 红 | 绿 |
| 已关闭 client 明确失败，不重复 stop | 绿 | 红 | 绿 |
| lease 重试使用当前 tick client | 红 | 红 | 绿 |
| 停止后永久写失败达到上限并留终态 | 红 | 红 | 绿 |
| drain 截止、取消等待、下一代接手 | 红 | 红 | 绿 |

${loc(failure,'persistent stop exceptions')} 起的 5 条测试覆盖以上持续故障。探针还实际调用 bridge.binding 验证交接视图不再等租约，并验证旧 run 交接不会覆盖新 run。188 的两条停止异常与新候选均绿，异常处理没有退化成 dcc 的永久 running。

### 10.4 最终闸门、差异和清单

treeHash \`${code.treeHash}\`，${code.files} 文件。testHash \`${freeze.testHash}\`，冻结登记 \`logs/s1t-test-freeze-m5-3i-r2-final2.json\`；原 fixtureHash 不变。相对 188 和 dcc 都只改变 managed-owner.mjs、managed-bridge.mjs、terminal-lease.mjs；未新增/删除产品文件。\`logs/m5-3i-product.diff\` 为相对 188 的实质修改。行尾审计 \`logs/m5-3i-r2-line-endings.json\`：未修改行的行尾差异 0，owner 原 32 条 LF 保留。

${draft?'最终矩阵运行中，尚未报告完成。':table(records)+'\n\n合计 '+totals.tests+'/'+totals.pass+'/'+totals.fail+'/'+totals.skip+'，全部 cleanup=true；原 18 profile，加三组缺陷和本轮持续故障双入口共 26 个 profile，另一次完整新 UI，共 27 份最终 manifest。'}

${draft?'同语料对照结果待最终收敛。':table(controls)}

${draft?'proof 待运行。':`\`node m5/tests/m5-3i-proof.mjs\` -> exit=0、passed=true，failures=[]；输出 \`logs/m5-3i-r2-proof.log\`。新旧 ${proof.pairs.length} 对计数一致，原始副作用逐处由 \`logs/m5-3i-r2-effects-*.json\` 证明；原始轨迹保留。三次完整 UI（旧、新、新重复）全部通过。严格第 13 条、原竞争红绿、N1 lease 正反例、回执、持续故障、清理均门控。最终清单 \`logs/m5-3i-final-code-sha256.json\`。`}

${draft?'收尾核查待所有运行退出。':`收尾 \`m5-3i-health.ps1\` exit=0，自有进程/监听/临时目录均 0；6960/18460 清单 ${JSON.stringify(health.listeners)}，证据 \`logs/m5-3i-final-health.json\`。受保护 ${start.protectedFiles.length} 文件、506 个冻结测试源及 22 个 runner core 均校验未变。未部署。`}

${measured}

### 10.5 部署、回退变化与已知风险

部署仍按 M5-4-部署说明执行：暂停入口并排空 writer，核对身份后请求旧 coordinator 退出；upgrade dry-run/审阅/apply 创建备份目录后，才复制 state，按原顺序换 coordinator 并刷新全部 managed bridge。顺序不变，不能用单边换代声称修复。需更新 coordinator 所加载的 owner/lease，刷新 bridge 的交接视图；runtime、用户配置、SDK/vendor 均无增量。本执行单未写线上。

managed/intent 字段新增 0、删除 0；新增持久文件格式 \`terminal-writes/stop-<sid>.json\` v1，包含 binding、intent、deactivate、stopped、attempts、reason、at。没有新增配置字段。备份必须包括该交接文件及原 archive 栅栏。旧版本不理解交接，新 owner 配旧 bridge 会把仍未落回 managed 的旧状态展示出来；旧 owner 配新 bridge不能保证接手。部署/回退前核对这些文件是否存在、所属 agent/run/epoch、实际终端、failed 回执、无 marker、managed 终态及 intent 收尾。**回退到旧代码前必须让新 owner 成功应用全部交接，并核对删除由应用完成，不能手工删除文件绕过。** 同时保留交接日志和 state 备份。188 仍是已有回退基线，但会重露原竞争；eb64/dcc 不作为稳定回退目标。

R1-3 不改：pending 回执的首次 persist 仍最多等 12 秒，再由已有 archive 栅栏保证作废后有限发起 stop。多个 managed 写者未减少，职责收敛留 S2b。永久性的整个文件系统不可写（managed、交接和日志均失败）无法制造持久证据；本实现明确记交接失败，不假报写入成功，此时需恢复存储后人工核对实际终端。所有运行只覆盖 fake Claude；冻结保护仍为前后 hash 校验。下一代无法接手时保留明确交接终态及 notice，等待存储/租约恢复及再次 coordinator 换代，不暗中无限重试 stop。
`;
const report=path.join(mRoot,'M5-3i-实施报告.md');let text=fs.readFileSync(report,'utf8');text=text.replace(/^当前状态：.*$/m,`当前状态：${draft?'返工 2 闸门运行中':'DONE'}。最新结果见第 10 节；此前各轮证据保留。未部署。`);text=text.replace(/\n## 10\. 返工 2[\s\S]*$/,'');fs.writeFileSync(report,text.trimEnd()+'\n\n'+section+'\n');
if(!draft){
 const files=[owner,bridge,lease,failure,receipt,'tests/r3/m5-3i-stop-failure-probe.mjs','tests/r3/m5-3i-stop-failure-client.mjs','tests/cases.json','tests/coverage-map.json','tests/m5-3i-gates.mjs','tests/m5-3i-proof.mjs','tests/m5-3i-r2-close-report.mjs','tests/m5-3i-health.ps1','M5-3i-实施报告.md',...start.protectedFiles.map(f=>f.file)];
 fs.writeFileSync(path.join(mRoot,'logs/m5-3i-delivery-sha256.json'),JSON.stringify({status:'DONE',hash:code.treeHash,testHash:freeze.testHash,files:[...new Set(files)].map(file=>({file,sha256:sha256(fs.readFileSync(path.join(mRoot,file)))}))},null,2));
 fs.writeFileSync(path.join(mRoot,'logs/m5-3i-r2-final-audit.json'),JSON.stringify({at:new Date().toISOString(),passed:true,hash:code.treeHash,testHash:freeze.testHash,protectedFiles:start.protectedFiles.length,frozenSources:freeze.files.length,core:freeze.core.length,totals,ownProcesses:0,ownListeners:0},null,2));
}console.log(JSON.stringify({status:draft?'RUNNING':'DONE',hash:code.treeHash,totals,report}));
