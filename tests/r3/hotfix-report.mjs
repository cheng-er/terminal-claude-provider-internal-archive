import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=import.meta.dirname,base=path.resolve(root,'../..'),logs=base+'/logs',m=manifest(),audit=JSON.parse(fs.readFileSync(logs+'/m5-2-r4-hotfix-code-audit.json'));
assert.equal(audit.treeHash,m.treeHash);assert.equal(JSON.parse(fs.readFileSync(logs+'/m5-2-final-code-sha256.json')).treeHash,m.treeHash);
const rows=[['unit','命令 A + sol-rework.test.mjs + hotfix-lazy.test.mjs',107],['m3','命令 B',77],['ui','node hotfix-scenarios.mjs（懒创建与空会话恢复原生界面）',6],['e2e','node rv-e2e.mjs',12],['legacy','node rv-legacy.mjs',5],['upgrade','node upgrade-rehearsal.mjs',6]];
for(const [name,,count]of rows){const text=fs.readFileSync(logs+'/m5-2-r4-hotfix-final-'+name+'.log','utf8'),head=JSON.parse(text.split('\n')[0]);assert.equal(head.treeHash,m.treeHash,name);assert.equal(head.cwd,root);assert(text.includes('\nexit=0\ncodeChanged=false'),name);if(['unit','m3'].includes(name)){assert(text.includes('# pass '+count));assert(text.includes('# fail 0'));assert(text.includes('# skipped 0'));}}
for(const name of ['start','web','reset','audit','cleanup']){const text=fs.readFileSync(logs+'/m5-2-r4-hotfix-final-'+name+'.log','utf8');assert.equal(JSON.parse(text.split('\n')[0]).treeHash,m.treeHash);assert(text.includes('\nexit=0\ncodeChanged=false'),name);}
const cleanup=JSON.parse(fs.readFileSync(logs+'/m5-2-r4-cleanup.json','utf8').replace(/^\uFEFF/,''));assert.equal(cleanup.listenerCount,0);assert.equal(cleanup.remainingOwnedCount,0);
const daemon=fs.readFileSync(base+'/paseo-home-r4/daemon.log','utf8');assert(daemon.includes('M5 isolation enforced'));assert(!daemon.includes('Loaded plugin'));assert(!daemon.includes('"provider":"claude"'));assert(!daemon.includes('"pluginId":'));
const red=JSON.parse(fs.readFileSync(logs+'/m5-2-r4-hotfix-ui-before.json','utf8'));assert.equal(red.facts.delivery.entries[0].state,'queued');assert.equal(red.facts.fakeInputs.length,0);
const report=`
## 热修 1

### 根因、修前复现与修后结果

上线基线为 \`${audit.beforeHash}\`。现场判断采用主会话给出的证据；先在测试假 Claude 中启用懒创建：受管运行默认启动时不建 transcript，普通消息回车提交才写用户记录，空会话 /exit 不制造 transcript，缺 transcript 的 --resume 明确以 24 失败。

修前用该模式跑真实隔离 daemon + 浏览器：新建→首条消息，8 秒后仍为 queued /“等待检查终端”，假 Claude 输入数为 0。证据：logs/m5-2-r4-hotfix-ui-red.log、hotfix-ui-before.json；原代码定向测试 5 项中 4 项失败、1 项旧会话拒绝路径通过（hotfix-red.log）。没有读取真实 Claude 的 transcript 或凭证。

修复沿用同一登记作为依据：只有本 run 首次 SessionStart 且 source=startup，或受管明确 freshSession 的启动，在登记当时确认 ENOENT 后才写 sessions[].awaitingTranscript=true。resume/普通旧登记不享受例外。

- delivery 在两次终端就绪检查都确认该标记且本会话尚未提交过时，以 startOffset=0 写入首条消息。等待回执期间文件尚未出现返回“暂无回执”，不抛 ENOENT、不重发、不冒充送达；出现后从 0 核对 UUID/sessionId/正文。transcriptStarted 持久记录尝试，防止下次缺文件又当新会话投递；保留原有 20 秒核实期限。
- reader 对已确认的新会话尚无文件返回空结果，不发“无法读取终端会话”；文件出现后正常 tail、回放和自动跟读。bridge 首次观察成功后，在登记锁内持久撤销 awaitingTranscript；同进程或重启后再丢失文件都仍属异常。freezeRegistration 对已确认、从未提交消息的空会话冻结为 endOffset=0/snapshotEmpty，不制造 snapshotUnavailable；旧会话 ENOENT 仍保留异常。
- managed-owner 恢复前同时核对 agent/session/run 身份、原登记的新会话标记、UserPromptSubmit 和普通投递尝试。如果 transcript 不存在且从未发过消息，清除仅在空会话中无用的 UUID，不带 --resume 新启。对话说明：“上次会话还没有发送第一条消息，没有可恢复的记录，已重新启动一个空会话。”有发送尝试/旧会话缺文件时绝不这样重置。
- /exit 共用 DeliveryQueue，因此退出检查也传递新会话标记，空会话归档可正常退出。coordinator fork binding 时保留完整 session 元数据，避免丢掉新会话证据。/show-terminal 的 viewer 只读身份登记与终端画面，不打开 transcript；无需产品代码改动。streaming 的 ledger、checkpoint 和 mapping 均独立于 transcript，已有 ENOENT 处理；新增单测与原生界面证明文件出现前流式可见、之后映射同一回复且只显示一次，streaming.mjs 无需修改。

修后懒创建界面 6/6：新建无文件→首条消息已送达且无 ENOENT 警告→回复先流式显示→文件跟读用户/助手且回复不重复→第二条消息→另一个空会话归档再恢复，不带 --resume 并出现说明。截图 tests/r3/shots/m5-hotfix-lazy-stream.png 已查看，首条消息显示“已送达”，回复流式内容可见，没有警告。

### 最终验证

cwd：\`${root}\`。统一运行器 \`node sol-run.mjs hotfix-final-<名称> <程序> <参数>\`，每份日志第一行同时记录 treeHash/cwd，末尾记录 exit=0、codeChanged=false。

|命令/场景|退出码|通过/失败/跳过|日志（logs/）|
|---|---:|---|---|
${rows.map(([name,cmd,count])=>'|'+cmd+'|0|'+count+'/0/0|m5-2-r4-hotfix-final-'+name+'.log|').join('\n')}
|start.ps1 -PreserveConfig / m5-start-web.ps1|0|隔离启动与日志安全断言通过|m5-2-r4-hotfix-final-start.log / m5-2-r4-hotfix-final-web.log|
|sol-reset-runtime.mjs|0|通过 token 确认 coordinator 换代|m5-2-r4-hotfix-final-reset.log|
|hotfix-audit.mjs|0|8 文件改动白名单、vendor 不变通过|m5-2-r4-hotfix-final-audit.log|
|sol-cleanup.ps1|0|6960/18460 监听 0、自有进程残留 0|m5-2-r4-hotfix-final-cleanup.log|

TAP 184/184（含 8 个热修新增测试），另有场景断言 29/29，共 213/213，无失败/跳过。单测在 18460 停止时运行。A/B 完整参数保存在各命令日志第 2 行。内置 claude provider=false、usage=false，测试 preload 阻断所有内置插件；各次 start.ps1 都断言日志 enforced + listening，daemon 原生日志未出现 Loaded plugin / pluginId / 内置 provider:claude。只启动 Node 假 Claude，未调用 Anthropic API。

保留的失败：首次完整单测 103/104，原因是原 upgrade.test.mjs 仍假设安装目录停留在旧 M4，实际已上线 a9fa655a，vendor 差异从预期 5 变成 0。该旧脚本在此轮只读复制过一次安装代码，未读 state、用户设置或凭证，未改安装目录；随后固定为 stage0 基线并保留精确差异/升级回退断言，最终107/107。首次修后 UI 首条消息/流式/第二条已通过，但空会话 /exit 超时：进程证据显示 coordinator PID 10052 创建于 13:31，早于最终源文件，是红灯清理期间被 hook 再启动的旧代码。修正测试清理脚本，在 daemon 正常关闭后重新枚举自有路径进程及后代，核对 PID/CreationDate 后清理，并以新 token 启动最终 owner；重跑 UI 6/6。失败证据 hotfix-ui-stale-owner.json 和对应日志保留，未把旧进程失败当最终代码通过。

### 最终代码与边界

treeHash：\`${m.treeHash}\`，${m.files} 文件。清单更新到 logs/m5-2-final-code-sha256.json；差异 logs/m5-2-r4-hotfix-final.diff；核查 logs/m5-2-r4-hotfix-code-audit.json。

相对上线版本修改 ${audit.changed.length} 个文件：${audit.changed.map(f=>'\`'+f+'\`').join('、')}。没有新增/删除生产文件，vendor 字节不变；未改线上代码/state、stage3a、review 或用户配置。新增测试 hotfix-lazy.test.mjs、hotfix-scenarios.mjs，并更新假 Claude、升级测试固定基线和清理竞态。最终 diff 已复核，未引入无条件缺文件回退或虚假送达。

收尾证据 logs/m5-2-r4-cleanup-targets.json / m5-2-r4-cleanup.json：listenerCount=0、remainingOwnedCount=0。先 token 正常停止自有 coordinator，再 lifecycle RPC 正常停止隔离 daemon；新增的关闭后枚举阻止漏掉停机期间派生的旧进程。未操作 16868/6962/6963 和用户终端；未读写 D:\\Obsidian，未派子任务。

已知风险/部署边界：本单只测假 Claude，真实官方 TUI、钩子时序与首次创建/真实 --resume 行为仍需主会话部署后冒烟。本热修的新会话许可由新的首次登记写入，缺乏该证据的旧登记保持报错，不自动把已有上下文当空会话重建；上线应确保旧 coordinator 及 bridge 已换代，并新建对话验收。没有坐实的其他 transcript 存在性假设遗留；未验证事项不宣称通过。
`;
fs.appendFileSync(base+'/M5-2-实施报告.md','\n'+report);console.log(JSON.stringify({treeHash:m.treeHash,files:m.files,totalPassed:213,report:base+'/M5-2-实施报告.md',cleanup}));
