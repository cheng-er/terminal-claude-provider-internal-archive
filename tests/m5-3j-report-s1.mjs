import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './support/snapshot.mjs';
const read=p=>JSON.parse(fs.readFileSync(path.join(mRoot,p),'utf8').replace(/^\uFEFF/,''));
const proof=read('logs/m5-3j-final-convergence.json'),health=read('logs/m5-3j-final-health.json');
if(!proof.passed||!health.passed)throw Error('Final proof and cleanup required');
const gate=proof.gate,repeat=proof.repeat,hash=gate.hash;
const rows=proof.pairs.map(p=>{const old=gate.records.find(r=>r.profile==='legacy-'+p.profile),now=gate.records.find(r=>r.profile===p.profile);return `| ${p.profile} | ${now.suite} | ${old.counts.pass}/${old.counts.tests} | ${now.counts.pass}/${now.counts.tests} | ${old.exit}/${now.exit} | true/true |`;});
const units=[...gate.records,...repeat.records].filter(r=>r.suite!=='unit').map(r=>read('logs/'+path.basename(path.dirname(r.manifest))+'-input-units.json'));
const effectFiles=[...proof.pairs.map(p=>JSON.parse(fs.readFileSync(p.effects,'utf8'))),JSON.parse(fs.readFileSync(proof.uiRepeatComparison.effects,'utf8'))],kills=effectFiles.reduce((n,e)=>n+e.killDifferences.length,0),writes=effectFiles.reduce((n,e)=>n+e.writeDifferences.length,0);
const sdk=c=>[c.write,c.Enter,c.kill,c.create].join('/'),fake=c=>[c.chunks,c.Enter,c.submit,c.exitSubmit].join('/');
const rawRows=proof.pairs.filter(p=>['native','ui'].includes(p.profile)).map(p=>`| ${p.profile} 新旧 | ${sdk(p.oldRaw)} | ${sdk(p.newRaw)} | ${fake(p.oldFake)} | ${fake(p.newFake)} |`);
const uiFirst=JSON.parse(fs.readFileSync(gate.records.find(r=>r.profile==='ui').manifest,'utf8')),uiSecond=JSON.parse(fs.readFileSync(repeat.records[0].manifest,'utf8'));
rawRows.push(`| UI 首轮/复跑 | ${sdk(uiFirst.rawSideEffects.counts)} | ${sdk(uiSecond.rawSideEffects.counts)} | ${fake(uiFirst.rawSideEffects.observedFake.counts)} | ${fake(uiSecond.rawSideEffects.observedFake.counts)} |`);
const total=gate.records.reduce((n,r)=>n+r.counts.tests,0),ui=repeat.records[0];
const text=`

## 7. 续 1：补完守卫证据与最终闸门

本节取代前文的未完成状态与旧续跑命令；前文 BLOCKED、旧候选和失败日志保留为历史。续 1 最终产品共 265 文件，冻结为 B3j：**${hash}**。stage 与冻结副本在最终核对时 hash 相等，清单为 logs/m5-3j-final-code-sha256.json。未部署；线上仍为用户告知的 B3i。

### writing 守卫红绿与非 writing 反例

tests/r3/m5-3j-writing.test.mjs:8 使用真实 bridge 和 Activity；只替换 SDK 为本地 fake，并以测试 preload 观察真实 Activity.poll。20000 emoji 的实际帧为 80012 字节，等待 1751ms。paste 后 fake 立即发出断连、恢复事件；Activity 在 writing 状态并发 inspect。去掉 bridge.mjs:252 的早退后，capture 从 2 变 3，固定 connection.losses 基线被重新赋值，原始写入由应有的单个 paste 变成 paste、Enter；因此该守卫必要，予以保留。正常连接时 paste、Enter 各一次；退出 writing 后再发短文，inspect 继续 capture，第二单元仍是 paste、Enter。

最终同语料证据：m5-3j-s1-r2-guard-red 为 2 测试、0 通过、2 失败、0 跳过、exit=1、cleanup=true；变体 ${read('logs/m5-3j-s1-r2-guard-mutation.json').treeHash} 相对最终快照只移除这一行守卫。m5-3j-s1-r2-original-guard-green 在原始 60c46c9d… 上为 2/2、exit=0、cleanup=true。变体范围、原始 capture/Activity/写入轨迹也由最终 proof 重验。

### 获准追加的单行修复与线上影响

native 原始轨迹暴露 managed-owner.mjs:242 的历史 stableExitDraft 分支，在本轮已 queued /exit 后再次发送 Enter。用户明确批准新增 !queued 条件；身份/连接失效守卫、delivery 公式和删除资格、bridge 失效锁存均保持。

tests/r3/m5-3j-exit-once.test.mjs:7 用真实 ManagedOwner.stop 和 fake client 保持退出前旧草稿 450ms，断言原始写入顺序。先在 60c46c9d… 跑红，再在 fcdc8994… 跑同一测试：两者均为 1 测试、0 通过、1 失败、0 跳过、exit=1、cleanup=true；两者原始序列均为 paste('/exit')、Enter、Enter。证据根目录分别为 artifacts/runs/m5-3j-s1-r2-exit-candidate-red、m5-3j-s1-r2-exit-baseline-red。修复后该测试及全部新增用例为 9/9、exit=0、cleanup=true，原始序列为 paste('/exit')、Enter。

**线上 B3i 已存在这个代码问题**：触发范围为 explicitRestart=true、隐藏终端（runtime/绑定/登记均未标可见）、本次 stop 已 queued /exit，而进程退出前 capture 仍返回 /exit 草稿。比如明确 /restart-terminal 的隐藏 stop。额外 SDK Enter 可能赶在退出落账前再次发出；本次 fake OS 证据中第一次 Enter 后 CLI 正在同步执行退出 hook，额外 SDK Enter未再形成第二条 fake submit，不能据此推断真实 CLI 没有影响。普通归档、可见终端不进入 forceHidden 分支；进入新输入单元前的已有 /exit 草稿恢复仍保留，继承回归验证其单独 Enter 与一次 submit。此修复不重贴正文、不加 ACK、不增加重试。

第一次诊断红灯 m5-3j-s1-exit-candidate-red 与仍在跑的旧 native 重叠，虽然得到三次写入，但 process/listener check 导致 cleanup=false，**不计入验收**。上面两个 s1-r2 红灯已在旧 native 清理结束后串行重跑。旧 60c46… 矩阵完成 26 profile 后按自有 PID/创建时间停止 driver，未中断测试子进程；其结果不复用为最终验收。

### 最终闸门表

统一产品 ${hash}，testHash=${proof.testHash}；fixtureHash 保持 2f97564c7ef266191a76085afebcc0cdd7bd2ffda0983474fccd4981fe9dc573。全部 profile 均无跳过，必选 case 实际观察齐全，前后 SUT hash 不变，processCheck exit=0。

| profile（新旧配对） | suite | 旧通过/总数 | 新通过/总数 | exit旧/新 | cleanup旧/新 |
|---|---|---:|---:|---|---|
${rows.join('\n')}
| UI 再完整复跑 | ui | — | ${ui.counts.pass}/${ui.counts.tests} | —/${ui.exit} | —/true |

矩阵共 28 profile、${total} 项全部通过；另一次完整 UI ${ui.counts.tests} 项通过。UI 完整新入口已跑两次，另有旧入口一次。最终矩阵为 logs/m5-3j-s1-r3-full.json，复跑为 logs/m5-3j-s1-r3-ui.json。legacy-A、A、legacy-B 复用同一最终产品及同一语料的 s1-r2 成功凭据，其余为 s1-r3；每条 receipt 都由最终 proof 重核。原始退出码、计数、失败名/上下文、测试命令和隔离清理凭据保存在各 manifest 及完整日志。

保留的一次非通过尝试：s1-r2-full 的 B 为 78/77/1/0，N5 父进程内容摘要比较失败，cleanup=true。原始子进程轨迹中 off-0 与 on-3 的 3946 条更新逐条 SHA-256 完全一致；父测试以 buffer+=b 逐块转换 UTF-8，未启用流式解码。另用拆开中文字节的确定性样例证明可产生替换字符及摘要不一致；因此将这次现象判断为父测试的分块解码误报，而不是产品回放差异。诊断与原失败均保留在 logs/m5-3j-s1-r2-B-replay-mismatch.json 和对应 run-root。未改测试、断言或语料，在相同 hash/testHash 上重跑 B 为 78/78、exit=0、cleanup=true，再继续矩阵；没有将失败项忽略或改作通过。

同最终语料在 B3i 的全部新增用例为 9 测试、0 通过、9 失败、0 跳过，exit=1、cleanup=true（artifacts/runs/m5-3j-s1-r2-baseline-red）。其中前六项分别证明公式/取消/失效/活 run/unknown/删除资格问题；writing 两项在 B3i 150ms 窗口早于 Activity 首次 poll，因无法观察 writing 重叠而失败，**守卫本身的因果红灯以仅去掉守卫的变体为准**。

### 原始副作用与收敛

执行 node m5/tests/m5-3j-proof.mjs s1-r3-full s1-r3-ui s1-r2 s1-r2-baseline-red → exit=0，logs/m5-3j-final-convergence.json 的 **passed=true**，14 对新旧计数一致。原始 SDK 差异逐处核验：条件清理 kill 差异 ${kills} 处，已登记 queued-takeover 写入差异 ${writes} 处；不通过缩窄原场景或重算总数消去差异。会话 /resume 随机 UUID 只在实际 session-switched 回执和原场景 proof 均成立后规范化，路径差异只规范化 attachment 路径。

| 对照 | SDK 旧/首轮（write/Enter/kill/create） | SDK 新/复跑 | PTY 旧/首轮（chunks/Enter/submit/exitSubmit） | PTY 新/复跑 |
|---|---|---|---|---|
${rawRows.join('\n')}

OS read chunk 边界不等于输入单元，块数可能不同。logs/m5-3j-pty-streams-native.json、m5-3j-pty-streams-ui.json、m5-3j-pty-streams-ui-repeat.json 保留每个终端的原始字节流 hash、字节数、源文件 hash 和精确规范化凭据：随机 UUID、附件路径和已登记 queued-takeover 分支之外，重建后的字节流完全相等。复跑 UI 的计数、SDK 差异、有序单元和原始字节流亦单独收敛通过。

tests/m5-3j-input-proof.mjs 对 5 个完整 integration/UI 运行的 ${units.reduce((n,u)=>n+u.units.length,0)} 个输入单元保留逐单元 SDK 源行号、帧字节数/摘要、Enter 调用和 fake PTY 原始 OS 输入中的字节位置。每个本轮 paste 的 Enter 为一次、顺序为完整 paste 后 Enter；既有 fixture 手动合写 /exit+Enter 单独标识，exitdraft 输入前恢复用原 scene-proof 的单独 Enter/一次 submit 正面证据单独标识，不误算成新 paste。配对核对每终端的有序单元，而非只比多重集合。九类负向注入（丢失原始 Enter、多发 SDK Enter、Enter 先于 paste、多发原始 Enter、多收原始 paste、SDK 合写多余 Enter、恢复后仍有额外 Enter、缺少正面证明的伪恢复、冒充第二次草稿恢复）均被拒绝，另有两个正面轨迹；见 logs/m5-3j-s1-input-proof-negative.json，可用 tests/m5-3j-input-proof-check.mjs 重验。没有把一次 SDK 调用称为一次 PTY 底层 write，也不把本地返回称为远端 ACK。

逐单元工具首次把 exitdraft 场景相隔 14 秒的普通 paste Enter 和预置草稿恢复 Enter 串接为连续两个回车，产生一次 proof 误判。定位后按独立 SDK 来源、准确的 raw event/字节位置和既有场景证明，把第二个 Enter 归还给草稿恢复单元；没有改产品或原始轨迹。诊断保留在 logs/m5-3j-s1-r3-exitdraft-unit-separation.json，负向控制证明同一 paste 真正多发 Enter 仍被拒绝。

每条原始 SDK 输入调用还必须归属到投递/恢复单元、单独 Esc，或已验证的只读 viewer 反例三连探针。UI 原始 SDK Enter 比投递 Enter 多 1，来自 tests/r3/m5-3f-rv-e2e.mjs:47 向 viewer 发送 typed-in-viewer、Enter、Esc 的既有负例；sceneEvidence 的 SHA-256、viewer terminalId、调用时间范围和“viewer input not forwarded”检查逐项核对。该 Enter 未进入 fake Claude，明确单列在每份 input-units.json 的 nonDeliveryControls 与 enterAccounting 中，不会被冒充为新的投递或被忽略。

### 最终差异、部署与收尾

相对 fcdc8994… 仍只修改 bridge.mjs、delivery.mjs、managed-owner.mjs，文件增删为 0；相对 60c46c9d… 唯一产品增量为 managed-owner.mjs:242 的 !queued 条件。最终原始差异见 logs/m5-3j-product.diff、logs/m5-3j-changes.json，最终完整文件清单见 logs/m5-3j-final-code-sha256.json。新增测试已登记 cases.json 与 coverage-map.json；corpus-scope.mjs 及 s1l-/s1o- 两组未修改。

最终产品行号：delivery.mjs:64 为删除资格，:95/:97 为两个删除入口，:256/:259 为完整帧计量和公式，:260/:265 为单元前后内存失效检查；bridge.mjs:141/:268 为登记身份失效锁存，:242 为连接/身份基线检查，:252 为 writing 早退；managed-owner.mjs:234/:236 为 /exit 失效守卫，:242 为获准的 !queued 单行条件，:249 为队列关闭及取消订阅。删除只改资格，期限不变；身份/断连证据只会阻止 Enter，不补写或重试。

未触碰线上安装目录、16868 或用户配置。经主会话批准部署时需换 coordinator 并刷新/重建 bridge；没有新增持久字段，无 schema 迁移。回退目标仍为 B3i fcdc8994…，但会重新带回本节已证明的显式隐藏重启重复 Enter 问题；有活动输入时应先排空再替换进程。

最终健康检查 logs/m5-3j-final-health.json：自有进程 0、6960/18460 监听 0、本单临时 work 目录 0，passed=true。已冻结快照及长日志是交付证据，保留。已知风险仍为 s=0/摄入速率的 U、本地延迟不保证远端执行、unknown 账本保守保留、真实 registry 清理并发非原子留 S4b；本轮 fake 不替代真 CLI 取样。历史 N5 父测试的 UTF-8 分块解码误报风险留给测试维护方，本单未扩大修改该语料。
`;
const file=path.join(mRoot,'M5-3j-实施报告.md'),before=fs.readFileSync(file,'utf8');
if(before.includes('## 7. 续 1：'))throw Error('Continuation already appended');
fs.appendFileSync(file,text);console.log(JSON.stringify({file,hash,total,repeat:ui.counts.tests,units:units.reduce((n,u)=>n+u.units.length,0)}));
