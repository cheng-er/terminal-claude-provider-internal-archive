import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {manifest,sha256} from './support/manifest.mjs';
const read=f=>JSON.parse(fs.readFileSync(path.join(mRoot,f),'utf8').replace(/^\uFEFF/,''));
const start=read('logs/m5-3i-r2-start.json'),drift=read('logs/m5-3i-r2-corpus-drift.json'),freeze=read('logs/s1t-test-freeze-m5-3i-r2-final2.json'),code=manifest(path.join(mRoot,'stage/terminal-chat')),baseline=manifest(path.join(mRoot,'artifacts/snapshots/18816c7a1bf44a8c53f4eb29d632addc4a0960c4a686d960f5b73354118af041/terminal-chat'));
assert.equal(code.treeHash,'fcdc8994a2850abf603425726ae5301669a0942926ae199cfb22d06b399daaa7');
for(const f of start.protectedFiles)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.file))),f.sha256);
for(const f of freeze.files)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.source),'utf8')),f.before);
assert.equal(freeze.testHash,drift.before);assert.equal(drift.core.length,0);assert.equal(drift.removed.length,0);
const gate=read('logs/m5-3i-r2-final2.json'),records=[...gate.records];
const ui=path.join(mRoot,'artifacts/runs/m5-3i-r2-final2-legacy-ui/manifest.json');
if(fs.existsSync(ui)&&!records.some(r=>r.manifest===ui)){const m=JSON.parse(fs.readFileSync(ui));records.push({profile:m.profile,manifest:ui,exit:m.exitCode,counts:m.counts,cleanup:m.cleanup.ok,testHash:m.testHash,exitSource:'runner manifest; outer queue deliberately stopped after cleanup'});}
const totals=records.reduce((t,r)=>{for(const k of Object.keys(t))t[k]+=r.counts[k];return t;},{tests:0,pass:0,fail:0,skip:0});
const failures=['测试语料在最终矩阵中发生外部新增/改动，testHash 不一致','最终矩阵、第二次完整 UI 和最终同语料红灯对照尚未齐备，不能收敛'];
const result={at:new Date().toISOString(),kind:'blocked-precondition; not a successful convergence proof',status:'NEEDS_CONTEXT',passed:false,convergenceExecuted:false,hash:code.treeHash,expectedTestHash:freeze.testHash,observedTestHashes:[...new Set(records.map(r=>r.testHash))],failures,drift,partialRecords:records,partialTotals:totals};
fs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-convergence.json'),JSON.stringify(result,null,2));
fs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json'),JSON.stringify({...code,baselineHash:baseline.treeHash,startHash:start.code.treeHash,differences:code.filesList.filter(f=>baseline.filesList.find(b=>b.path===f.path)?.sha256!==f.sha256),fromStartDifferences:code.filesList.filter(f=>start.code.filesList.find(b=>b.path===f.path)?.sha256!==f.sha256)},null,2));
if(process.argv.includes('--record-only')){console.log(JSON.stringify({status:result.status,passed:false,hash:code.treeHash,totals}));process.exit(0);}
const health=read('logs/m5-3i-final-health.json');assert.equal(health.remainingOwnedCount,0);assert.equal(health.ownedListenerCount,0);assert.equal(health.remainingOwnedDirectories.length,0);
assert(fs.existsSync(path.join(mRoot,'logs/m5-3i-r2-drift-queue-stopped.json')));
const rel=f=>path.relative(mRoot,f).replaceAll('\\','/'),table=rows=>['| profile | exit | tests/pass/fail/skip | cleanup | testHash 前缀 | manifest |','|---|---:|---|---|---|---|',...rows.map(r=>`| ${r.profile} | ${r.exit}${r.exitSource?'（manifest）':''} | ${['tests','pass','fail','skip'].map(k=>r.counts[k]).join('/')} | ${r.cleanup} | ${r.testHash.slice(0,12)} | [manifest](${rel(r.manifest)}) |`)].join('\n');
const controls=['r2-red-failure','r2-red-receipt','r2-base-failure','r2-base-receipt','r2-base-lease','r2-before-race','r2-b3g'].flatMap(label=>read('logs/m5-3i-'+label+'.json').records);
const proofExit=read('logs/m5-3i-r2-proof-exit.json');assert.notEqual(proofExit.exit,0);
const file=path.join(mRoot,'M5-3i-实施报告.md');let report=fs.readFileSync(file,'utf8');
report=report.replace(/^当前状态：.*$/m,'当前状态：NEEDS_CONTEXT。返工 2 产品修改已完成，最终闸门因测试语料并发漂移中止；最新证据见第 10.6 节。未部署。');
report=report.replace('最终矩阵运行中，尚未报告完成。',`最终闸门中止；以下 ${records.length} 份是已完成结果，合计 ${totals.tests}/${totals.pass}/${totals.fail}/${totals.skip}，不构成最终通过。\n\n`+table(records));
report=report.replace('同语料对照结果待最终收敛。','以下是冻结 final2 语料之前完成的红灯/基线对照；最终同语料对照尚未执行：\n\n'+table(controls));
report=report.replace('proof 待运行。',`\`node m5/tests/m5-3i-proof.mjs\` -> exit=${proofExit.exit}，因最终输入缺失未能收敛，完整错误 \`logs/m5-3i-r2-proof.log\`。\`logs/m5-3i-final-convergence.json\` 明确 passed=false、convergenceExecuted=false。`);
report=report.replace('收尾核查待所有运行退出。',`收尾 health exit=0：自有进程/监听/临时目录均 0；6960/18460 清单 ${JSON.stringify(health.listeners)}。\`logs/m5-3i-final-health.json\`。`);
report=report.replace('最终同语料红灯见下表，不能把预期红计作产品通过。','初次及中间冻结语料的红灯见下表；最终统一语料对照未重跑，不能把预期红计作产品通过。');
report=report.replace('被测 runner 已正常清理；只结束记录 PID/CreationDate 对应的自有驱动，见 `logs/m5-3i-r2-interrupted-matrix-owner.json`。','该早期矩阵 legacy-A 已清理；随后 A 被中止留下的两个自有临时目录，在收尾时按绝对路径、token 和链接目标核验后清理，回执 `logs/m5-3i-r2-interrupted-temp-cleanup.json`，原快照与 stage 均未变。自有驱动身份见 `logs/m5-3i-r2-interrupted-matrix-owner.json`。');
const added=drift.changes.map(f=>`- \`${f.source}\`，当前哈希 \`${f.before}\`；冻结 final2 中不存在。`).join('\n');
const appendix=`
### 10.6 测试语料并发漂移：NEEDS_CONTEXT

在 native 新入口结束时发现其 testHash=\`141feee2adc5b032da08f38ff371ce467bd4851ee37c1a85c2dbaa5c1e9bf01d\`，前 23 份均使用 final2 的 \`${freeze.testHash}\`。定点复算得到 \`${drift.after}\`，源文件数量由 506 变为 511。新增文件如下，均非本单创建；未删除或改写这些文件：

${added}

证据 \`logs/m5-3i-r2-corpus-drift.json\` 和 \`logs/s1t-test-freeze-m5-3i-r2-drift-probe.json\`。原 506 份冻结源逐一仍匹配；runner core 22、cases.json、legacy fixture 未改，fixtureHash 不变。stage 仍为 \`${code.treeHash}\`，265 文件，受保护 ${start.protectedFiles.length} 文件及 bridge fence 未变。因此不是本轮产品 hash 漂移；新增源进入 S1-T 全语料 hash，使本轮矩阵无法满足同一冻结语料的收敛条件。

发现后停止排队：当前 legacy-ui 完整结束并由 runner 清理后，按记录 PID/CreationDate/命令行仅结束本单队列及其父驱动，未结束/复用外部监听者。\`logs/m5-3i-r2-drift-stop-identities.json\`、\`logs/m5-3i-r2-drift-queue-stopped.json\` 为证据。该 UI 的外层退出码若未采集，表中明确标为 manifest 值；没有把中止的整个命令列为成功。未启动后续新 UI、第二次新 UI 或最终同语料红灯队列。

实现验证：本轮持续故障双入口各 5/5、回执双入口各 4/4、lease 双入口各 2/2；全部单元组 1368/1368，native 新旧各 35/35。\`logs/m5-3i-r2-interim-effects.json\` 已证明 12 对入口计数与副作用比较通过，仍不替代最终 proof。dcc 修复前持续故障为 5/0/5/0，回执为 4/3/1/0；188 对照分别 5/2/3/0、4/2/2/0，均 cleanup=true。最后新增的 bridge 交接/旧 run 身份断言尚需在最终统一语料下补齐同基线红灯。

需要主会话：协调 tests/r3 的并发写入者，提供或裁定稳定的 S1-T 测试语料（含新增 S1L/S1O 是否属于本单入口范围，尤其本单不运行 vendor-sync 的约束），再重新执行完整 26 profile 矩阵、完整 UI 第二次以及同语料红灯对照和收敛 proof。不能仅以已完成的子集报 DONE，也不通过移除外部文件或放宽 testHash 取绿。

部署与回退说明仍见 10.5；本轮没有部署。\`coverage-map.json\` 的 m5_3i_rework1 为历史登记，当前停止异常和上限终态口径由 m5_3i_rework2 替代。最终产品清单已更新到 \`logs/m5-3i-final-code-sha256.json\`，产品 diff 已更新；当前交付状态是 NEEDS_CONTEXT。
`;
report=report.replace(/\n### 10\.6 测试语料并发漂移[\s\S]*$/,'');fs.writeFileSync(file,report.trimEnd()+'\n\n'+appendix);
const files=['stage/terminal-chat/managed-owner.mjs','stage/terminal-chat/managed-bridge.mjs','stage/terminal-chat/terminal-lease.mjs','tests/r3/m5-3i-stop-failure.test.mjs','tests/r3/m5-3i-stop-failure-probe.mjs','tests/r3/m5-3i-stop-failure-client.mjs','tests/r3/m5-3i-stop-receipt.test.mjs','tests/cases.json','tests/coverage-map.json','tests/m5-3i-gates.mjs','tests/m5-3i-proof.mjs','tests/m5-3i-r2-blocked-report.mjs','tests/m5-3i-r2-stop-on-drift.ps1','M5-3i-实施报告.md',...start.protectedFiles.map(f=>f.file)];
fs.writeFileSync(path.join(mRoot,'logs/m5-3i-delivery-sha256.json'),JSON.stringify({status:'NEEDS_CONTEXT',hash:code.treeHash,testHash:freeze.testHash,files:[...new Set(files)].map(file=>({file,sha256:sha256(fs.readFileSync(path.join(mRoot,file)))}))},null,2));
fs.writeFileSync(path.join(mRoot,'logs/m5-3i-r2-final-audit.json'),JSON.stringify({at:new Date().toISOString(),status:'NEEDS_CONTEXT',convergencePassed:false,hash:code.treeHash,protectedFiles:start.protectedFiles.length,frozenSources:freeze.files.length,externalAdditions:drift.changes.length,partialTotals:totals,ownProcesses:0,ownListeners:0},null,2));
console.log(JSON.stringify({status:'NEEDS_CONTEXT',passed:false,hash:code.treeHash,totals,report:file}));
