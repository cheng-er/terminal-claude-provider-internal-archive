import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {manifest,sha256} from './support/manifest.mjs';
import {corpusSources,hashTestCorpus} from './support/corpus-scope.mjs';
const read=f=>JSON.parse(fs.readFileSync(path.join(mRoot,f),'utf8').replace(/^\uFEFF/,'')),draft=process.argv.includes('--draft');
const start=read('logs/m5-3i-s2-start.json'),freeze=read('logs/s1t-test-freeze-m5-3i-s2-final.json'),comparison=read('logs/m5-3i-s2-corpus-comparison.json'),code=manifest(path.join(mRoot,'stage/terminal-chat'));
assert.equal(code.treeHash,start.hash);assert.equal(code.treeHash,'fcdc8994a2850abf603425726ae5301669a0942926ae199cfb22d06b399daaa7');
for(const f of start.protectedFiles)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.file))),f.sha256,f.file);
for(const f of freeze.files)assert.equal(sha256(fs.readFileSync(path.join(mRoot,f.source),'utf8')),f.before,f.source);
for(const f of freeze.core)assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/support',f.file))),f.sha256,f.file);
assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),freeze.catalog);assert.equal(sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs'))),freeze.legacy);
assert.equal(hashTestCorpus({files:corpusSources(mRoot),core:freeze.core.map(f=>({file:f.file,sha256:sha256(fs.readFileSync(path.join(mRoot,'tests/support',f.file)))})),catalog:sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),legacy:sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs')))}),freeze.testHash,'current corpus changed, including newly added non-excluded files');
assert.equal(comparison.priorSourceReconstructedHash,comparison.priorHash);assert.equal(comparison.originalSourceDifferences.length,0);
let proof,health,rows=[],controls=[],totals={tests:0,pass:0,fail:0,skip:0};
if(!draft){proof=read('logs/m5-3i-final-convergence.json');health=read('logs/m5-3i-final-health.json');assert(proof.passed);assert.equal(proof.hash,code.treeHash);assert.equal(proof.testHash,freeze.testHash);assert.equal(health.remainingOwnedCount,0);assert.equal(health.ownedListenerCount,0);assert.equal(health.remainingOwnedDirectories.length,0);rows=[...proof.gate.records,...proof.repeat.records];controls=[...Object.values(proof.r2Controls).flatMap(g=>g.records),...proof.baseLease.records,...proof.n1Red.flatMap(g=>g.records),...proof.red.records,...proof.b3g.records];for(const r of rows)for(const k of Object.keys(totals))totals[k]+=r.counts[k];}
const loc=(f,needle)=>{const n=fs.readFileSync(path.join(mRoot,f),'utf8').split(/\r?\n/).findIndex(s=>s.includes(needle))+1;assert(n>0,needle);return '`'+f+':'+n+'`';},rel=f=>path.relative(mRoot,f).replaceAll('\\','/');
const table=rs=>['| profile / 对照 | exit | tests/pass/fail/skip | cleanup | manifest |','|---|---:|---|---|---|',...rs.map(r=>`| ${r.manifest.includes('s2-red-')?'dcc 红灯 / ':r.manifest.includes('s2-base-')?'188 基线 / ':r.manifest.includes('n1-red')?'eb64 N1 红灯 / ':r.manifest.includes('before-race')?'188 竞争红灯 / ':r.manifest.includes('b3g')?'B3g 严格分支红灯 / ':''}${r.profile}${r.manifest.includes('ui-repeat')?'（第二次完整新 UI）':''} | ${r.exit} | ${['tests','pass','fail','skip'].map(k=>r.counts[k]).join('/')} | ${r.cleanup} | [manifest](${rel(r.manifest)}) |`)].join('\n');
const scope=!draft?proof.corpusScope:{freeze:freeze.corpusScope,current:null,runs:[]};
const section=`## 11. 补充 2：精确排除并行测试语料，重新完成闸门

### 11.1 授权范围与产品不变量

依据主会话“ M5-3i 补充 2 ”裁定，只排除以下四个前缀。未删除、移动、修改这些文件，未执行它们的测试：

- \`tests/r3/s1l-\`
- \`tests/r3/s1o-\`
- \`tests/fixtures/s1l/\`
- \`tests/fixtures/s1o/\`

开工再次计算 stage：\`${code.treeHash}\`，${code.files} 文件；与返工 2 候选逐文件相同。已有 ${start.protectedFiles.length} 份 M5-3i 用例及夹具字节不变，清单 \`logs/m5-3i-s2-start.json\`；产品差异为 0。本节解除 10.6 中的范围阻断；此前 NEEDS_CONTEXT、旧语料和失败收敛历史保留在 \`logs/m5-3i-s2-prior-*.json\` 与前节，不将其改写为通过。

### 11.2 排除机制及位置

${loc('tests/support/corpus-scope.mjs','CORPUS_EXCLUDED_PREFIXES=')} 定义冻结常量，${loc('tests/support/corpus-scope.mjs','function corpusExcluded')} 用规范的相对路径作精确 startsWith 匹配。目录按尾斜杠匹配；没有大小写泛化或更宽的 s1* 通配。\`tests/r3/s1l.test.mjs\`、\`tests/r3/s1o.test.mjs\`、\`tests/fixtures/s1l-extra/\`、\`tests/fixtures/s1o-extra/\` 及 \`tests/r3/nested/s1l-other.mjs\` 不被这条新规则排除。原有文件类型、递归边界和历史 fixture 输入域不变。

${loc('tests/support/corpus-scope.mjs','function corpusSources')} 与 ${loc('tests/support/corpus-scope.mjs','hashTestCorpus=')} 分别提供源码枚举和实际 testHash 算法；${loc('tests/support/freeze-tests.mjs','const files=corpusSources')} 直接复用。${loc('tests/support/adapter.mjs','if(corpusExcluded')} 在读取和复制前跳过授权源码；${loc('tests/support/run.mjs','const selected=')} 同样检查所选入口的源路径，${loc('tests/support/run.mjs','receipt.testHash=hashTestCorpus')} 以过滤后的 transforms 和完整 core/catalog/legacy 计算 hash。S1-L/O fixture 目录不属于原历史输入白名单，仍不复制或纳入 fixtureHash；四个前缀的源和 fixture 均计入排除遥测。

${loc('tests/support/corpus-scope.mjs','function excludedCorpusInventory')} 只遍历排除项的文件名并统计普通文件，不读取它们的内容，不跟随链接。排除清单、逐前缀数量和逐文件路径同时写入 freeze、adaptation.json、runner manifest。元数据可随并行方写入变化，不进入 testHash；被纳入的源码、core 和原 fixture 继续受 hash 保护。

${loc('tests/m5-3i-proof.mjs','const scopeFreeze=')} 起的收敛检查：所有最终正例和产品红灯对照共用一个 testHash；每份排除清单必须严格等于四项常量，数量与唯一文件列表、分项合计一致，每个排除文件都满足该列表；实际 transforms 不得包含任何被排除源。proof 还会重新枚举当前源码、core/catalog/legacy 并计算实际 hash，最后一次运行结束后的清单外新增同样会使收敛失败。完整保存各次排除数量及列表，不能仅在报告里口头说明。

### 11.3 语料基准与不沿用旧结果的理由

最终 testHash=\`${freeze.testHash}\`，507 个源码、23 个 runner core；fixtureHash 仍为 \`2f97564c7ef266191a76085afebcc0cdd7bd2ffda0983474fccd4981fe9dc573\`。冻结文件 \`logs/s1t-test-freeze-m5-3i-s2-final.json\`。

排除后，原 506 份源码与 final2 全部匹配；以原 core/catalog/legacy 重建旧指纹严格等于 \`${comparison.priorHash}\`。本次实际加入了新守卫源码、core 中的共享规则及接线、catalog 登记，因此实际 hash 不等于 final2。按裁定从头重跑全部矩阵，**没有沿用此前 25 个 profile 的通过结果，也没有重标旧 manifest 的 testHash**。差异证据 \`logs/m5-3i-s2-corpus-comparison.json\`。

| 排除前缀 | 冻结时普通文件数 | 最终盘点数 |
|---|---:|---:|
${freeze.corpusScope.excludedPrefixes.map(p=>`| \`${p}\` | ${freeze.corpusScope.countsByPrefix[p]} | ${scope.current?scope.current.countsByPrefix[p]:'运行中'} |`).join('\n')}
| 合计 | ${freeze.corpusScope.excludedFileCount} | ${scope.current?scope.current.excludedFileCount:'运行中'} |

${draft?'逐运行的排除数量待最终 proof。':`最终 proof 的 \`corpusScope.runs\` 保存 ${scope.runs.length} 份同语料运行的逐项数量和文件列表；采集数量范围 ${Math.min(...scope.runs.map(r=>r.excludedFileCount))}～${Math.max(...scope.runs.map(r=>r.excludedFileCount))}。数量变化不会掩盖清单外的改动。`}

### 11.4 新守卫：授权项可变，清单外新增仍报漂移

${loc('tests/r3/m5-3i-corpus-scope.test.mjs','test(')}：在本轮独立且带所有权标记的目录创建正常源码，得到基线；再创建四类授权排除样本，要求源指纹不变、排除数量恰为 4 且每项 1；检查近似名称不被排除；新增 \`tests/r3/m5-3i-outside-prefix.mjs\` 后，要求其出现在纳入清单、源数量变为 2、实际 hash 改变。最后按所有权清理并断言 cleanup=true。用例登记 ${loc('tests/cases.json','"id": "m5-3i-s2-corpus-scope"')}，职责登记 ${loc('tests/coverage-map.json','"m5_3i_supplement2"')}。

先使用不排除的基线实现运行，self=36/35/1/0、exit=1、cleanup=true，错误正是“only the four authorized prefixes may be omitted”，见 \`artifacts/runs/m5-3i-s2-guard-red-self/manifest.json\`。接线后定向 self=36/36/0/0、exit=0、cleanup=true，见 \`m5-3i-s2-guard-green-self\`。机制改动前的红灯使用旧 harness，单独保留其原 testHash，不纳入最终入口配对；下面的产品红灯对照全部使用新的统一语料。

首次定向命令误用了当时尚不支持的 self 模式，进入旧 A：507/507 但 exit=1（新增 required case 未执行），不作为守卫红灯。已增加模式合法性检查和明确 self 路由；旧 A 清理后结束了自有驱动，竞态中已开始的后继 A 中止且不计通过，其遗留目录按绝对路径、token、无进程和链接目标核验后清理。证据 \`logs/m5-3i-s2-incorrect-mode-identities.json\`、\`logs/m5-3i-s2-misrouted-cleanup.json\`，产品和快照 hash 未变。未修改原测试断言。新守卫仅增加到 self/legacy-self，旧 A 命令及 A 计数保持一致。

### 11.5 最终闸门及收敛

命令为 \`node m5/tests/m5-3i-gates.mjs ${code.treeHash} s2-final full\` 和同候选 \`s2-ui-repeat repeat-ui\`；全部子命令、cwd、退出码和完整输出保存 \`logs/m5-3i-s2-*.log\`。测试一律经过 S1-T runner，SUT 为该 hash 对应的冻结副本。

${draft?'最终矩阵运行中，未报告完成。':table(rows)+'\n\n合计 '+totals.tests+'/'+totals.pass+'/'+totals.fail+'/'+totals.skip+'。26 个 profile 的新旧入口全部重跑，包含 native 新旧各一次；新 UI 完整运行两次，旧 UI 完整运行一次，共 27 份正例 manifest。全部 exit=0、cleanup=true、skip=0。'}

${draft?'最终同语料产品红灯对照待补齐。':table(controls)}

${draft?'收敛 proof 待执行。':`\`node m5/tests/m5-3i-proof.mjs\` -> exit=0、passed=true、failures=[]；日志 \`logs/m5-3i-s2-proof.log\`，证据 \`logs/m5-3i-final-convergence.json\`。所有最终正例及产品红灯对照均为 testHash ${proof.testHash}；13 对入口计数一致，原始副作用逐处相等或由既有登记分支证明，文件 \`logs/m5-3i-s2-effects-*.json\`。排除名单、数量、新增守卫、严格第 13 条、失败回执、lease、有限重试/drain/交接一并门控。`}

### 11.6 最终清单、收尾、部署与风险

最终 treeHash=\`${code.treeHash}\`，${code.files} 文件；\`logs/m5-3i-final-code-sha256.json\` 为最终逐文件清单。补充 2 没有产品 diff；相对 188 的原三份产品实质差异仍在 \`logs/m5-3i-product.diff\`，行尾审计保持原结果。

${draft?'收尾待全部驱动退出后核查。':`收尾 health exit=0，自有进程/监听/临时目录均为 0；6960/18460 清单 ${JSON.stringify(health.listeners)}，证据 \`logs/m5-3i-final-health.json\`。${start.protectedFiles.length} 份已有用例、507 份冻结源、23 个 core 和 catalog/legacy 均校验；产品逐文件仍匹配补充 2 起点。`}

未部署。部署顺序与返工 2 第 10.5 节相同：需配套更换 coordinator、刷新 bridge；补充 2 不增加产品字段、文件格式、配置或混用风险，也不改变回退前处理 stop 交接文件的要求。pending 回执首次 lease 最多等待 12 秒，按裁定登记为已知风险；多 managed 写者仍留 S2b，仅验证 fake Claude，冻结仍以前后 hash 校验保护。排除的 S1-L/O 测试属于各自任务，不纳入 M5-3i 的验收范围。
`;
const target=path.join(mRoot,'M5-3i-实施报告.md');let report=fs.readFileSync(target,'utf8');report=report.replace(/^当前状态：.*$/m,`当前状态：${draft?'补充 2 闸门运行中':'DONE'}。最新结果见第 11 节；此前范围漂移与返工记录保留。未部署。`);report=report.replace(/\n## 11\. 补充 2[\s\S]*$/,'');fs.writeFileSync(target,report.trimEnd()+'\n\n'+section+'\n');
if(!draft){
 const files=['stage/terminal-chat/managed-owner.mjs','stage/terminal-chat/managed-bridge.mjs','stage/terminal-chat/terminal-lease.mjs','tests/support/corpus-scope.mjs','tests/support/freeze-tests.mjs','tests/support/adapter.mjs','tests/support/run.mjs','tests/r3/m5-3i-corpus-scope.test.mjs','tests/cases.json','tests/coverage-map.json','tests/m5-3i-gates.mjs','tests/m5-3i-proof.mjs','tests/m5-3i-s2-close-report.mjs','tests/m5-3i-health.ps1','M5-3i-实施报告.md',...start.protectedFiles.map(f=>f.file)];
 fs.writeFileSync(path.join(mRoot,'logs/m5-3i-delivery-sha256.json'),JSON.stringify({status:'DONE',hash:code.treeHash,testHash:freeze.testHash,files:[...new Set(files)].map(file=>({file,sha256:sha256(fs.readFileSync(path.join(mRoot,file)))}))},null,2));
 fs.writeFileSync(path.join(mRoot,'logs/m5-3i-s2-final-audit.json'),JSON.stringify({at:new Date().toISOString(),passed:true,hash:code.treeHash,testHash:freeze.testHash,productUnchanged:true,protectedFiles:start.protectedFiles.length,frozenSources:freeze.files.length,core:freeze.core.length,excludedPrefixes:scope.excludedPrefixes,excludedFileCount:scope.current.excludedFileCount,totals,ownProcesses:0,ownListeners:0},null,2));
}console.log(JSON.stringify({status:draft?'RUNNING':'DONE',hash:code.treeHash,testHash:freeze.testHash,totals,report:target}));
